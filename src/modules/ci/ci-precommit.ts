import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ci-precommit — `ta ci-precommit` generates .pre-commit-config.yaml as a
 * staged gate: the local `ta-gate-staged` hook runs `npx ta gate` only when
 * staged files match the files filter, and pre-commit's stash guarantees the
 * gate evaluates the staged snapshot rather than the dirty working tree.
 * A pinned remote hooks repo provides cacheable fixer hooks.
 */

const HOOK_IDS = ['ta-gate-staged', 'trailing-whitespace', 'end-of-file-fixer'];

function skipList(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const id = part.trim();
    if (id && HOOK_IDS.includes(id) && !out.includes(id)) out.push(id);
  }
  return out;
}

function filesRegex(fast: boolean): string {
  // fast mode narrows the staged-file filter to TypeScript sources only;
  // the full mode also lets JSON/YAML edits trigger the gate.
  return fast ? '\\.(ts|tsx|mts|cts)$' : '\\.(ts|tsx|mts|cts|js|mjs|cjs|json|yaml|yml)$';
}

function precommitYaml(fast: boolean, skip: string[]): string {
  const lines: string[] = [
    '# .pre-commit-config.yaml — emitted by typescript-anything (`ta ci-precommit`).',
    '# ta-gate-staged runs the project gate against the staged snapshot: pre-commit',
    '# stashes unstaged changes while hooks run, so the gate sees exactly what is',
    '# about to be committed, and only when a matching file is staged.',
    "minimum_pre_commit_version: '3.2.0'",
    'default_stages: [pre-commit]',
    'ci:',
    `  skip: [${skip.join(', ')}]`,
    'repos:',
    '  - repo: https://github.com/pre-commit/pre-commit-hooks',
    '    rev: v5.0.0',
    '    hooks:',
    '      - id: trailing-whitespace',
    '      - id: end-of-file-fixer',
    '  - repo: local',
    '    hooks:',
    '      - id: ta-gate-staged',
    '        name: ta gate (staged snapshot)',
    '        entry: npx ta gate',
    '        language: system',
    '        pass_filenames: false',
    `        files: ${filesRegex(fast)}`,
    '        stages: [pre-commit]',
    '',
  ];
  return lines.join('\n');
}

const ciPrecommitCommand: CommandSpec = {
  name: 'ci-precommit',
  summary: 'Generate .pre-commit-config.yaml — a staged-snapshot ta gate plus pinned remote fixer hooks, with fast mode and ci.skip flags.',
  description:
    'Emits a pre-commit config whose local ta-gate-staged hook (language: system, pass_filenames: false) runs `npx ta gate` only when staged files match the files filter — pre-commit stashes unstaged changes while hooks run, so the gate evaluates the staged snapshot. A pinned pre-commit-hooks repo (rev v5.0.0) adds cacheable fixer hooks, and ci.skip marks hooks that pre-commit.ci remote runs should skip. --fast narrows the files filter to TypeScript sources. Refuses to overwrite an existing config without --force.',
  usage: 'ta ci-precommit [--fast] [--skip ta-gate-staged,trailing-whitespace] [--force]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const root = ctx.config.root;
      const rawSkip = typeof args.flags.skip === 'string' ? args.flags.skip : '';
      const dropped: string[] = [];
      if (rawSkip) {
        for (const part of rawSkip.split(',')) {
          const id = part.trim();
          if (id && !HOOK_IDS.includes(id)) dropped.push(id);
        }
      }
      for (const id of dropped) ctx.log.warn(`ci-precommit: unknown hook id '${id}' dropped from ci.skip (known: ${HOOK_IDS.join(', ')})`);
      const skip = skipList(rawSkip);
      const fast = args.flags.fast === true || args.flags.fast === 'true';
      const out = path.join(root, '.pre-commit-config.yaml');
      let exists = false;
      try {
        await fsp.access(out);
        exists = true;
      } catch {
        /* not written yet */
      }
      const force = args.flags.force === true || args.flags.force === 'true';
      if (exists && !force) {
        ctx.log.error('ci-precommit: .pre-commit-config.yaml already exists — pass --force to overwrite');
        return 2;
      }
      const tmp = `${out}.tmp`;
      await fsp.writeFile(tmp, precommitYaml(fast, skip), 'utf8');
      await fsp.rename(tmp, out);
      ctx.log.table([
        { hook: 'ta-gate-staged', scope: 'staged snapshot', files: filesRegex(fast), entry: 'npx ta gate' },
        { hook: 'trailing-whitespace + end-of-file-fixer', scope: 'remote repo (rev v5.0.0)', files: 'default', entry: 'pre-commit managed' },
      ]);
      ctx.log.info('ci-precommit: staged gate — pre-commit stashes unstaged changes while hooks run, so the gate evaluates exactly the staged snapshot');
      ctx.log.info(`ci-precommit: fast mode ${fast ? 'ON (TS sources only)' : 'OFF (TS/JS/JSON/YAML staged files trigger the gate)'}`);
      ctx.log.info(`ci-precommit: remote cache — pre-commit-hooks@v5.0.0 environments are fetched once per pinned rev and reused from the local pre-commit cache`);
      ctx.log.info(`ci-precommit: skip flags — ci.skip: [${skip.length ? skip.join(', ') : '(empty)'}] tells pre-commit.ci remote runs which hooks to skip`);
      if (exists) ctx.log.warn('ci-precommit: overwrote an existing config (--force)');
      return 0;
    } catch (err) {
      ctx.log.error(`ci-precommit: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'ci-precommit',
  name: 'Pre-commit',
  category: 'ci',
  description: 'Generates a staged-gate pre-commit config (ta ci-precommit): a local ta-gate hook that fires only when matching files are staged and evaluates the staged snapshot, plus pinned remote fixer hooks, a fast TS-only mode, and pre-commit.ci skip flags.',
  keywords: ['pre-commit', 'hooks', 'staged', 'gate', 'cache', 'pre-commit-ci'],
  features: [
    { id: 'ci-precommit:staged-only', name: 'Staged only', description: 'The ta-gate-staged hook binds to stages: [pre-commit] with a files filter, and pre-commit stashes unstaged changes while hooks run — the gate evaluates exactly the staged snapshot.', kind: 'command' },
    { id: 'ci-precommit:fast-mode', name: 'Fast mode', description: '--fast narrows the files filter to \\.(ts|tsx|mts|cts)$ so only TypeScript-source commits trigger the gate; the full filter also reacts to staged JS/JSON/YAML files.', kind: 'command' },
    { id: 'ci-precommit:skip-flags', name: 'Skip flags', description: '--skip <ids> populates the ci.skip list (validated against the known hook ids) that pre-commit.ci remote runs honor to skip selected hooks.', kind: 'policy' },
    { id: 'ci-precommit:remote-cache', name: 'Remote cache', description: 'Includes the pre-commit-hooks repo pinned at rev v5.0.0 — environments are downloaded once per pinned rev and served from the local pre-commit cache on later runs.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(ciPrecommitCommand);
  },
};

export default m;
