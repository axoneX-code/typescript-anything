import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function preCommitYaml(): string {
  const lines: string[] = [
    '# .pre-commit-config.yaml — emitted by typescript-anything (`ta emit-precommit`).',
    '# Local hooks only: `language: system` means pre-commit installs NOTHING',
    '# (no additional_dependencies, no network) — `npx` resolves ta from the repo.',
    'repos:',
    '  - repo: local',
    '    hooks:',
    '      - id: ta-gate-ts',
    '        name: ta gate (typescript-anything)',
    '        language: system',
    '        entry: npx ta gate',
    '        files: \\.(ts|tsx|mts|cts|jsx)$',
    '        pass_filenames: false',
    '',
  ];
  return lines.join('\n');
}

function huskyPreCommit(): string {
  const lines: string[] = [
    '#!/usr/bin/env sh',
    '# .husky/pre-commit — husky-lite alternative emitted by `ta emit-precommit`.',
    '# Activate once: git config core.hooksPath .husky',
    'npx ta gate',
    '',
  ];
  return lines.join('\n');
}

const emitPrecommit: CommandSpec = {
  name: 'emit-precommit',
  summary: 'Write .pre-commit-config.yaml (local ta-gate hook) plus a .husky/pre-commit alternative when no hooks dir exists.',
  description:
    'Emits a local-repo pre-commit config whose only hook runs `npx ta gate` filtered to TS/JSX files (pass_filenames: false — the gate is project-wide), with no additional_dependencies. When .husky/ is absent it also writes a husky-lite .husky/pre-commit script (chmod 755). Both writes refuse to overwrite without --force.',
  usage: 'ta emit-precommit [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const yamlOut = path.join(root, '.pre-commit-config.yaml');
    let yamlExists = false;
    try { await fsp.access(yamlOut); yamlExists = true; } catch { /* not written yet */ }
    if (yamlExists && !force) {
      ctx.log.error('.pre-commit-config.yaml already exists — pass --force to overwrite');
      return 2;
    }
    await atomicWrite(yamlOut, preCommitYaml());
    ctx.log.info('wrote .pre-commit-config.yaml (local hook: npx ta gate on TS files, system language, no additional_dependencies)');

    let huskyDir = false;
    try {
      const st = await fsp.stat(path.join(root, '.husky'));
      huskyDir = st.isDirectory();
    } catch { /* .husky absent */ }
    if (!huskyDir) {
      const huskyOut = path.join(root, '.husky', 'pre-commit');
      let huskyExists = false;
      try { await fsp.access(huskyOut); huskyExists = true; } catch { /* not written yet */ }
      if (huskyExists && !force) {
        ctx.log.warn('.husky/pre-commit exists — skipping the husky-lite alternative (pass --force to overwrite)');
      } else {
        await atomicWrite(huskyOut, huskyPreCommit());
        await fsp.chmod(huskyOut, 0o755);
        ctx.log.info('husky-lite: wrote .husky/pre-commit (chmod 755) — activate with: git config core.hooksPath .husky');
      }
    } else {
      ctx.log.info('.husky already present — leaving your hooks untouched; wire `npx ta gate` into .husky/pre-commit yourself');
    }
    return 0;
  },
};

const m: Module = {
  id: 'adapter-ci-precommit',
  name: 'Pre-commit Adapter',
  category: 'adapters',
  description: 'Emits a local-repo pre-commit config running `npx ta gate` on TS files, plus a husky-lite .husky/pre-commit alternative when no hooks dir exists.',
  keywords: ['pre-commit', 'husky', 'hooks', 'gate', 'lint-staged'],
  features: [
    { id: 'adapter-ci-precommit:precommit-emit', name: 'Precommit emit', description: 'ta emit-precommit writes .pre-commit-config.yaml atomically with a single local repo hook; refuses to overwrite an existing config without --force (exit 2).', kind: 'command' },
    { id: 'adapter-ci-precommit:ta-gate-hook', name: 'TA gate hook', description: 'The hook uses language: system with entry `npx ta gate`, files filter \\\\.(ts|tsx|mts|cts|jsx)$ and pass_filenames: false — the gate runs project-wide, only when TS-family files are staged, and nothing is ever installed by pre-commit.', kind: 'command' },
    { id: 'adapter-ci-precommit:husky-lite', name: 'Husky lite', description: 'When the .husky directory is absent the command also writes .husky/pre-commit (`npx ta gate`, chmod 755) with the activation line git config core.hooksPath .husky; an existing .husky tree is never touched.', kind: 'command' },
    { id: 'adapter-ci-precommit:force-guard', name: 'Force guard', description: 'Both the YAML and the husky-lite script refuse overwrites without --force — the husky-lite skip degrades to a warn instead of failing the command.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitPrecommit);
  },
};

export default m;
