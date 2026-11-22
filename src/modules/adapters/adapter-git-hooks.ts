import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, spawnAsync } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function preCommitHook(): string {
  const lines: string[] = [
    '#!/bin/sh',
    '# .githooks/pre-commit — emitted by typescript-anything (`ta emit-git-hooks`).',
    '# Warn-only: gate failures are reported but never block the commit.',
    "# The strict enforcement point is .githooks/pre-push.",
    "npx ta gate || echo 'ta gate FAILED (warn-only pre-commit; .githooks/pre-push is strict)' >&2",
    '',
  ];
  return lines.join('\n');
}

function prePushHook(): string {
  const lines: string[] = [
    '#!/bin/sh',
    '# .githooks/pre-push — emitted by typescript-anything (`ta emit-git-hooks`).',
    '# Strict: a failing gate blocks the push (exit code propagates).',
    'npx ta gate',
    '',
  ];
  return lines.join('\n');
}

const emitGitHooks: CommandSpec = {
  name: 'emit-git-hooks',
  summary: 'Write .githooks/pre-commit (warn-only) + .githooks/pre-push (strict) and set git core.hooksPath.',
  description:
    'Emits a .githooks directory with a warn-only pre-commit hook (`npx ta gate || true` semantics — failures are echoed, the commit proceeds) and a strict pre-push hook whose exit code propagates. Both are chmod 755, and the command runs `git config core.hooksPath .githooks` via spawnAsync. Refuses to overwrite existing hooks without --force.',
  usage: 'ta emit-git-hooks [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const targets: Array<[string, string]> = [
      ['pre-commit', preCommitHook()],
      ['pre-push', prePushHook()],
    ];
    const existing: string[] = [];
    for (const [name] of targets) {
      try {
        await fsp.access(path.join(root, '.githooks', name));
        existing.push(`.githooks/${name}`);
      } catch { /* hook absent */ }
    }
    if (existing.length > 0 && !force) {
      ctx.log.error(`${existing.join(' and ')} already exist${existing.length > 1 ? '' : 's'} — pass --force to overwrite`);
      return 2;
    }
    for (const [name, body] of targets) {
      const abs = path.join(root, '.githooks', name);
      await atomicWrite(abs, body);
      await fsp.chmod(abs, 0o755);
      ctx.log.info(`wrote .githooks/${name} (chmod 755, ${name === 'pre-commit' ? 'warn-only' : 'strict'})`);
    }
    const res = await spawnAsync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: root });
    if (res.code === 0) {
      ctx.log.info('git core.hooksPath set to .githooks');
    } else {
      const reason = res.stderr.trim() || (res.code === null ? 'git could not be spawned' : `exit ${res.code}`);
      ctx.log.warn(`could not set core.hooksPath (${reason}) — run manually: git config core.hooksPath .githooks`);
    }
    return 0;
  },
};

const m: Module = {
  id: 'adapter-git-hooks',
  name: 'Git Hooks Adapter',
  category: 'adapters',
  description: 'Installs .githooks pre-commit (warn-only) and pre-push (strict) hooks calling `npx ta gate`, and points git core.hooksPath at them.',
  keywords: ['git', 'hooks', 'pre-commit', 'pre-push', 'gate', 'hookspath'],
  features: [
    { id: 'adapter-git-hooks:hookspath-set', name: 'HooksPath set', description: 'After writing the hooks the command runs `git config core.hooksPath .githooks` through spawnAsync, degrading to a logged manual instruction when git fails or is absent.', kind: 'command' },
    { id: 'adapter-git-hooks:pre-commit-warn', name: 'Pre-commit warn', description: '.githooks/pre-commit calls `npx ta gate || echo … >&2` — the `|| true` semantics keep the exit status 0 so gate failures warn without blocking the commit.', kind: 'command' },
    { id: 'adapter-git-hooks:pre-push-strict', name: 'Pre-push strict', description: '.githooks/pre-push calls `npx ta gate` bare — the gate exit code propagates and a failing gate blocks the push.', kind: 'command' },
    { id: 'adapter-git-hooks:chmod-exec', name: 'Chmod exec', description: 'Both hook files are chmod 755 via fs promises chmod right after the atomic write, so git can execute them immediately.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitGitHooks);
  },
};

export default m;
