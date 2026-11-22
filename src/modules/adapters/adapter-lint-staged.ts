import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function lintstagedRc(): string {
  return JSON.stringify(
    {
      '*.{js,ts}': ['npx ta gate --json'],
    },
    null,
    2,
  ) + '\n';
}

const emitLintStaged: CommandSpec = {
  name: 'emit-lint-staged',
  summary: 'Write .lintstagedrc.json mapping *.{js,ts} to `npx ta gate --json`.',
  description:
    'Emits a lint-staged config whose single glob mapping runs the gate in --json mode for staged JS/TS files. The command prints the argv-length chunking note and the pre-commit integration ordering (hooks first, lint-staged payload second). Refuses to overwrite without --force.',
  usage: 'ta emit-lint-staged [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.lintstagedrc.json');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.lintstagedrc.json already exists — pass --force to overwrite');
      return 2;
    }
    await atomicWrite(out, lintstagedRc());
    ctx.log.info('wrote .lintstagedrc.json (*.{js,ts} → npx ta gate --json)');
    ctx.log.info(
      'note (maxLen): lint-staged appends matched file paths to the command and auto-chunks when the expanded command line would exceed the OS argv limit (~128KiB on Linux) — keep the mapped command short, as emitted.',
    );
    ctx.log.info(
      'note (ordering): run `ta emit-precommit` or `ta emit-git-hooks` BEFORE `ta emit-lint-staged` — the hook layer must exist first; inside it, the lint-staged entry (ta gate --json) runs before any formatter steps you add later.',
    );
    return 0;
  },
};

const m: Module = {
  id: 'adapter-lint-staged',
  name: 'Lint-staged Adapter',
  category: 'adapters',
  description: 'Emits .lintstagedrc.json mapping *.{js,ts} to `npx ta gate --json`, documenting argv chunking and pre-commit integration order.',
  keywords: ['lint-staged', 'pre-commit', 'gate', 'staged-files', 'json-mode'],
  features: [
    { id: 'adapter-lint-staged:staged-emit', name: 'Staged emit', description: 'ta emit-lint-staged writes .lintstagedrc.json atomically, refusing to overwrite an existing config without --force (exit 2).', kind: 'command' },
    { id: 'adapter-lint-staged:glob-map', name: 'Glob map', description: 'The single glob mapping "*.{js,ts}" covers staged JavaScript and TypeScript files (add jsx/tsx variants alongside when the port reaches them).', kind: 'command' },
    { id: 'adapter-lint-staged:gate-json-mode', name: 'Gate JSON mode', description: 'The mapped command runs `npx ta gate --json` so lint-staged gets structured gate results instead of table output.', kind: 'command' },
    { id: 'adapter-lint-staged:ordering-note', name: 'Ordering note', description: 'On every emit the command logs the integration ordering with the pre-commit adapters (emit hooks first, then lint-staged) and the argv-limit chunking note for long command mappings.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitLintStaged);
  },
};

export default m;
