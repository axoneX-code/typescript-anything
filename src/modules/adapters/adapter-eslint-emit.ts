import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

/** Existing flat-config filenames that would compete with the emitted one. */
const EXISTING = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs'] as const;

function eslintConfig(): string {
  return [
    '// eslint.config.js — flat config emitted by typescript-anything (`ta emit-eslint`).',
    '// NOTE: this command installs NOTHING. Enable the config by installing the toolchain once:',
    '//   npm i -D eslint @eslint/js typescript-eslint',
    "import js from '@eslint/js';",
    "import tseslint from 'typescript-eslint';",
    '',
    'export default tseslint.config(',
    "  { ignores: ['dist/**', '.ta/**', 'node_modules/**'] },",
    '  js.configs.recommended,',
    '  ...tseslint.configs.recommended,',
    ');',
    '',
  ].join('\n');
}

const emitEslint: CommandSpec = {
  name: 'emit-eslint',
  summary: 'Write eslint.config.js (flat config) with a documented typescript-eslint install line and ignore paths.',
  description:
    'Emits a flat-config eslint.config.js using typescript-eslint recommended presets. No dependencies are installed — the header comment documents the exact install line. Ignores dist, .ta, and node_modules. Refuses to overwrite any existing eslint.config.* without --force.',
  usage: 'ta emit-eslint [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const outAbs = path.join(root, 'eslint.config.js');
    const present: string[] = [];
    for (const rel of EXISTING) {
      try {
        await fsp.access(path.join(root, rel));
        present.push(rel);
      } catch { /* config variant absent */ }
    }
    if (present.length > 0 && !force) {
      ctx.log.error(`${present.join(', ')} already exist${present.length > 1 ? '' : 's'} — pass --force to overwrite eslint.config.js`);
      return 2;
    }
    for (const rel of present) {
      if (rel !== 'eslint.config.js') {
        ctx.log.warn(`${rel} also present — remove it so the flat config is not ambiguous`);
      }
    }
    await atomicWrite(outAbs, eslintConfig());
    ctx.log.info('wrote eslint.config.js (flat config, typescript-eslint recommended; install line documented in the header)');
    return 0;
  },
};

const m: Module = {
  id: 'adapter-eslint-emit',
  name: 'ESLint Emit Adapter',
  category: 'adapters',
  description: 'Emits a flat eslint.config.js with typescript-eslint recommended presets, ignore paths, and a documented (never auto-run) install line.',
  keywords: ['eslint', 'flat-config', 'typescript-eslint', 'lint', 'scaffold'],
  features: [
    { id: 'adapter-eslint-emit:flat-config', name: 'Flat config', description: 'Emits the eslint.config.js flat-config format (export default tseslint.config(...)) with @eslint/js and typescript-eslint recommended presets stacked in order.', kind: 'command' },
    { id: 'adapter-eslint-emit:ignore-paths', name: 'Ignore paths', description: 'The ignores entry lists dist/**, .ta/**, and node_modules/** so build output and artifacts are never linted.', kind: 'command' },
    { id: 'adapter-eslint-emit:install-doc-comment', name: 'Install doc comment', description: 'The header comment documents the exact install line (npm i -D eslint @eslint/js typescript-eslint) — the command itself installs nothing and only writes the file.', kind: 'command' },
    { id: 'adapter-eslint-emit:force-guard', name: 'Force guard', description: 'Refuses to write when any eslint.config.js/.mjs/.cjs already exists (and warns about surviving siblings) unless --force is passed.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitEslint);
  },
};

export default m;
