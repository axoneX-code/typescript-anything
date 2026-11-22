import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ci-gitlab-ci — `ta ci-gitlab` generates a two-file GitLab pipeline: a main
 * .gitlab-ci.ta.yml plus .gitlab/ci/ta-templates.yml (a hidden .ta-base job
 * pulled in via `include: local:` and extended by every job). Jobs flow
 * record → verify → gate wired by `needs`, carrying .ta/ artifacts with a
 * 1-week expiry between stages.
 */

const TEMPLATE_REL = '.gitlab/ci/ta-templates.yml';

function nodeVersion(raw: unknown): number {
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10);
    if (n > 0) return n;
  }
  return 22;
}

function mainYml(outName: string, templateRel: string): string {
  const lines: string[] = [
    `# ${outName} — emitted by typescript-anything (\`ta ci-gitlab\`).`,
    '# Wire it as the project CI/CD config path (Settings → CI/CD → CI config path),',
    `# or copy over .gitlab-ci.yml with --out .gitlab-ci.yml --force. Base jobs: ${templateRel}.`,
    'include:',
    `  - local: '${templateRel}'`,
    '',
    'stages:',
    '  - record',
    '  - verify',
    '  - gate',
    '',
    'ta-record:',
    '  extends: .ta-base',
    '  stage: record',
    '  script:',
    '    - npm ci',
    '    - npx ta record',
    '  artifacts:',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '',
    'ta-verify:',
    '  extends: .ta-base',
    '  stage: verify',
    '  needs: [ta-record]',
    '  script:',
    '    - npm ci',
    '    - npx ta replay',
    '    - npx ta diff',
    '  artifacts:',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '',
    'ta-gate:',
    '  extends: .ta-base',
    '  stage: gate',
    '  needs: [ta-record, ta-verify]',
    '  script:',
    '    - npm ci',
    '    - npx ta gate',
    '  artifacts:',
    '    when: always',
    '    paths:',
    '      - .ta/',
    '    expire_in: 1 week',
    '',
  ];
  return lines.join('\n');
}

function templateYml(node: number): string {
  const lines: string[] = [
    '# .gitlab/ci/ta-templates.yml — hidden base job for ta CI (`ta ci-gitlab`).',
    '# Included from the main pipeline file; every job extends .ta-base.',
    '.ta-base:',
    `  image: node:${node}`,
    '  rules:',
    "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
    "    - if: '$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH'",
    "    - if: '$CI_PIPELINE_SOURCE == \"push\"'",
    '      changes:',
    '        - src/**/*',
    '        - package.json',
    '        - package-lock.json',
    '',
  ];
  return lines.join('\n');
}

const ciGitlabCommand: CommandSpec = {
  name: 'ci-gitlab',
  summary: 'Generate a GitLab pipeline (main yml + included .ta-base template) — record/verify/gate stages with artifacts, rules, and needs wiring.',
  description:
    'Emits two files: the main pipeline (default .gitlab-ci.ta.yml) with stages record → verify → gate, jobs wired by needs so replay/diff consume recorded .ta/ artifacts and the gate consumes both, and .gitlab/ci/ta-templates.yml — a hidden .ta-base job (image + rules) pulled in via include: local: and extended by every job. Refuses to overwrite either file without --force.',
  usage: 'ta ci-gitlab [--node 22] [--out .gitlab-ci.ta.yml] [--force]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const node = nodeVersion(args.flags.node);
      const root = ctx.config.root;
      const rawOut = typeof args.flags.out === 'string' ? args.flags.out.trim() : '';
      const outName = rawOut || '.gitlab-ci.ta.yml';
      const main = path.join(root, outName);
      const template = path.join(root, TEMPLATE_REL);
      const force = args.flags.force === true || args.flags.force === 'true';
      const existing: string[] = [];
      for (const p of [main, template]) {
        try {
          await fsp.access(p);
          existing.push(path.relative(root, p));
        } catch {
          /* not written yet */
        }
      }
      if (existing.length > 0 && !force) {
        ctx.log.error(`ci-gitlab: ${existing.join(' and ')} already exist${existing.length > 1 ? '' : 's'} — pass --force to overwrite`);
        return 2;
      }
      const templateRel = TEMPLATE_REL.replaceAll('\\', '/');
      await fsp.mkdir(path.dirname(template), { recursive: true });
      await fsp.writeFile(template, templateYml(node), 'utf8');
      await fsp.writeFile(main, mainYml(outName, templateRel), 'utf8');
      ctx.log.table([
        { file: outName, role: 'main pipeline (stages: record, verify, gate)' },
        { file: templateRel, role: `included hidden .ta-base (image: node:${node}, rules + changes)` },
      ]);
      ctx.log.info(`ci-gitlab: wrote ${outName} + ${templateRel} — jobs extend .ta-base via include: local:; .ta/ artifacts expire in 1 week (gate uploads when: always)`);
      if (existing.length > 0) ctx.log.warn(`ci-gitlab: overwrote existing file(s) (--force): ${existing.join(', ')}`);
      return 0;
    } catch (err) {
      ctx.log.error(`ci-gitlab: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'ci-gitlab-ci',
  name: 'GitLab CI',
  category: 'ci',
  description: 'Generates a GitLab CI pipeline (ta ci-gitlab): record → verify → gate stages wired by needs, .ta/ artifacts with 1-week expiry, MR/default-branch/push-changes rules, and a shared .ta-base template pulled in through include: local:.',
  keywords: ['gitlab', 'ci', 'pipeline', 'stages', 'artifacts', 'rules', 'include'],
  features: [
    { id: 'ci-gitlab-ci:stages', name: 'Stage define', description: 'Declares the record → verify → gate stages with three jobs wired by needs: replay/diff consume the recorded .ta/ artifacts and the gate consumes both upstream jobs.', kind: 'command' },
    { id: 'ci-gitlab-ci:artifacts', name: 'Artifact policy', description: 'Every job declares .ta/ artifacts with expire_in: 1 week; the gate job uploads with when: always so evidence survives a failing gate.', kind: 'command' },
    { id: 'ci-gitlab-ci:rules', name: 'Rules sketch', description: 'The .ta-base template carries rules for merge_request_event pipelines, the default branch, and push pipelines filtered by changes: on src/**, package.json, and the lockfile.', kind: 'command' },
    { id: 'ci-gitlab-ci:includes', name: 'Include local', description: 'The main pipeline pulls .gitlab/ci/ta-templates.yml via include: local:; every job extends the hidden .ta-base job defined there, so image and rules live in exactly one place.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(ciGitlabCommand);
  },
};

export default m;
