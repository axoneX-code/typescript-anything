import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ci-release-flow — `ta release` plans (and with --apply performs) a release:
 * semver bump, changelog cut of [Unreleased] into [v<next>], annotated git
 * tag, an npm publish step wired for provenance, and a written provenance
 * record digesting the cut.
 */

type Pkg = Record<string, unknown> & { name?: unknown; version?: unknown };

function git(args: string[], cwd: string, timeoutMs = 15000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      execFile('git', args, { cwd, timeout: timeoutMs, maxBuffer: 4194304 }, (err, stdout) => {
        resolve(err ? null : String(stdout).trim());
      });
    } catch {
      resolve(null);
    }
  });
}

function bump(v: string, kind: 'major' | 'minor' | 'patch'): string | null {
  const mm = /^(\d+)\.(\d+)\.(\d+)(?:[-+][^\s]+)?$/.exec(v.trim());
  if (!mm) return null;
  const maj = Number(mm[1]);
  const min = Number(mm[2]);
  const pat = Number(mm[3]);
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

function conventionalSubjects(log: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of log.split('\n')) {
    const subject = line.trim();
    if (!/^(?:feat|fix|perf|docs|refactor|test|build|ci|chore|revert)(?:\([^)]{1,64}\))?!?:\s+\S/.test(subject)) continue;
    if (seen.has(subject)) continue;
    seen.add(subject);
    out.push(subject);
    if (out.length >= 20) break;
  }
  return out;
}

async function cutChangelog(root: string, next: string, subjects: string[], force: boolean): Promise<{ text: string | null; note: string }> {
  const file = path.join(root, 'CHANGELOG.md');
  let base = '# Changelog\n';
  try {
    base = await fsp.readFile(file, 'utf8');
  } catch {
    /* absent — start a fresh changelog */
  }
  const today = new Date().toISOString().slice(0, 10);
  if (base.split('\n').some((l) => l.startsWith(`## [${next}]`)) && !force) {
    return { text: null, note: `CHANGELOG.md already has a [${next}] heading — pass --force to re-cut` };
  }
  const section = [`## [${next}] - ${today}`, ...subjects.map((s) => `- ${s}`), ''].join('\n');
  if (/^## \[Unreleased\][^\n]*$/m.test(base)) {
    return { text: base.replace(/^## \[Unreleased\][^\n]*$/m, section), note: `cut the [Unreleased] section into [${next}]` };
  }
  const lines = base.split('\n');
  const at = lines.findIndex((l) => /^## \[/.test(l));
  if (at === -1) return { text: `${base.trimEnd()}\n\n${section}`, note: 'appended the first version section' };
  return { text: [...lines.slice(0, at), section, '', ...lines.slice(at)].join('\n'), note: 'inserted the version section above the previous release' };
}

const releaseCommand: CommandSpec = {
  name: 'release',
  summary: 'Plan or apply a release: semver bump, changelog cut, git tag, publish steps, and a provenance record.',
  description:
    'Reads the project version, computes the next semver, cuts conventional-commit subjects from git log into the changelog, and writes a release plan plus a provenance record under the artifacts dir. With --apply it also writes package.json, CHANGELOG.md, and the annotated v<next> git tag. Publish steps are planned (npm publish --provenance --access public) and meant to run from CI with OIDC.',
  usage: 'ta release [--bump major|minor|patch] [--apply] [--force]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const root = ctx.config.root;
      const bumpFlag = typeof args.flags.bump === 'string' ? args.flags.bump.trim().toLowerCase() : 'patch';
      if (bumpFlag !== 'major' && bumpFlag !== 'minor' && bumpFlag !== 'patch') {
        ctx.log.error(`release: --bump must be major|minor|patch (got '${bumpFlag}')`);
        return 2;
      }
      let pkg: Pkg;
      try {
        pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Pkg;
      } catch {
        ctx.log.error('release: no readable package.json at the project root');
        return 2;
      }
      const current = typeof pkg.version === 'string' ? pkg.version : '';
      const next = bump(current, bumpFlag);
      if (next === null) {
        ctx.log.error(`release: package.json version '${current || '(absent)'}' is not plain semver — cannot cut a release`);
        return 2;
      }
      const apply = args.flags.apply === true || args.flags.apply === 'true';
      const force = args.flags.force === true || args.flags.force === 'true';
      const name = typeof pkg.name === 'string' && pkg.name ? pkg.name : 'unnamed-app';
      const subjects = conventionalSubjects((await git(['log', '--pretty=%s', '-n', '200'], root)) ?? '');
      const change = await cutChangelog(root, next, subjects, force);
      const sha = await git(['rev-parse', 'HEAD'], root);
      const digest = createHash('sha256').update(`${name}@${next}|${sha ?? 'no-git'}|${change.text ?? ''}`).digest('hex').slice(0, 16);
      const artDir = path.isAbsolute(ctx.config.artifactsDir) ? ctx.config.artifactsDir : path.join(root, ctx.config.artifactsDir);
      await fsp.mkdir(artDir, { recursive: true });
      await fsp.writeFile(
        path.join(artDir, 'release-provenance.json'),
        JSON.stringify(
          {
            subject: `${name}@${next}`,
            from: current,
            to: next,
            gitCommit: sha ?? 'no-git',
            tagName: `v${next}`,
            digest,
            createdAt: new Date().toISOString(),
            provenance: { intended: true, publishFlag: '--provenance', requires: 'npm >= 9.5 inside GitHub Actions or GitLab CI (OIDC token exchange)' },
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      const steps: Array<{ step: string; cmd: string; status: string }> = [
        { step: 'version', cmd: `npm version ${bumpFlag} --no-git-tag-version`, status: apply ? 'applied' : 'planned' },
        { step: 'changelog-cut', cmd: `cut [Unreleased] → [${next}] in CHANGELOG.md`, status: apply ? (change.text ? 'applied' : 'blocked') : 'planned' },
        { step: 'tag', cmd: `git tag -a v${next} -m 'release v${next}'`, status: apply ? 'applied' : 'planned' },
        { step: 'publish', cmd: 'npm publish --provenance --access public', status: 'planned (run from CI with OIDC)' },
        { step: 'provenance', cmd: `${path.relative(root, artDir) || '.'}/release-provenance.json`, status: 'written' },
      ];
      if (apply) {
        try {
          pkg.version = next;
          await fsp.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');
        } catch (err) {
          steps[0].status = 'failed';
          ctx.log.warn(`release: version write failed (${err instanceof Error ? err.message : String(err)})`);
        }
        if (change.text !== null) {
          try {
            await fsp.writeFile(path.join(root, 'CHANGELOG.md'), change.text, 'utf8');
          } catch (err) {
            steps[1].status = 'failed';
            ctx.log.warn(`release: changelog write failed (${err instanceof Error ? err.message : String(err)})`);
          }
        } else {
          steps[1].status = 'blocked';
          ctx.log.warn(`release: changelog cut skipped — ${change.note}`);
        }
        const tagged = await git(['tag', '-a', `v${next}`, '-m', `release ${next}`], root);
        steps[2].status = tagged !== null ? 'applied' : 'failed (git tag)';
        if (tagged === null) ctx.log.warn('release: git tag failed (no repo or dirty tree) — tag manually after review');
      }
      await fsp.writeFile(path.join(artDir, 'release-plan.json'), JSON.stringify({ from: current, to: next, bump: bumpFlag, conventionalCommits: subjects.length, steps }, null, 2) + '\n', 'utf8');
      ctx.log.table(steps.map((s) => ({ step: s.step, status: s.status, cmd: s.cmd })));
      ctx.log.info(`release: ${name} ${current || '0.0.0'} → ${next} (${subjects.length} conventional commits cut; changelog: ${change.note})`);
      ctx.log.info(`release: plan at ${path.join(artDir, 'release-plan.json')} — re-run with --apply to write version/changelog/tag`);
      return 0;
    } catch (err) {
      ctx.log.error(`release: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'ci-release-flow',
  name: 'Release Flow',
  category: 'ci',
  description: 'Automates the release cut (ta release): semver bump, [Unreleased] changelog cut from conventional commits, annotated git tag, npm publish steps, and a written provenance record.',
  keywords: ['release', 'semver', 'changelog', 'tag', 'publish', 'provenance'],
  features: [
    { id: 'ci-release-flow:tag', name: 'Tag create', description: 'With --apply the flow runs `git tag -a v<next> -m "release <next>"`; a failing or absent git repo degrades to a logged manual instruction instead of crashing.', kind: 'command' },
    { id: 'ci-release-flow:changelog-cut', name: 'Changelog cut', description: 'Cuts the [Unreleased] section (or inserts a fresh section above the previous release) as [v<next>] with today’s date and up to 20 conventional-commit subjects from git log.', kind: 'command' },
    { id: 'ci-release-flow:publish-steps', name: 'Publish steps', description: 'The written release plan orders the publish steps — npm version, changelog cut, tag, and `npm publish --provenance --access public` meant to run from CI with OIDC.', kind: 'command' },
    { id: 'ci-release-flow:provenance', name: 'Provenance record', description: 'Writes <artifactsDir>/release-provenance.json with subject, git commit, tag name, a sha256 digest of the cut, and the npm provenance intent (--provenance requires npm ≥ 9.5 + CI OIDC).', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerCommand(releaseCommand);
  },
};

export default m;
