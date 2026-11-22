import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * adapter-codespaces — `ta codespaces` emits a Codespaces-oriented dev
 * container configuration under .devcontainer/codespaces/ (selectable when
 * creating a codespace), with the Codespaces-specific onOpenCommand plus a
 * post-create bootstrap script. Existing files are skipped without --force.
 */

interface Emit { rel: string; text: string }

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

function devcontainerJson(): string {
  return JSON.stringify(
    {
      name: 'typescript-anything (codespaces)',
      image: 'mcr.microsoft.com/devcontainers/javascript-node:22',
      features: {
        'ghcr.io/devcontainers/features/node:1': { version: '22', additionalVersions: 'none' },
        'ghcr.io/devcontainers/features/git:1': {},
      },
      remoteEnv: { TA_ARTIFACTS_DIR: '/workspaces/${localWorkspaceFolder}/.ta' },
      postCreateCommand: 'bash .devcontainer/codespaces/on-create.sh',
      postStartCommand: 'npx ta report || true',
      onOpenCommand: 'code -r REPORT.md || true',
      customizations: { codespaces: { openFile: 'README.md' } },
    },
    null,
    2,
  ) + '\n';
}

function onCreateSh(): string {
  return [
    '#!/usr/bin/env bash',
    '# codespaces post-create bootstrap for typescript-anything',
    'set -euo pipefail',
    '',
    'npm ci --no-audit --no-fund',
    'mkdir -p .ta',
    'npx tsc --version',
    'echo "codespace ready: npm ci done, .ta/ present, tsc $(npx tsc --version)"',
    '',
  ].join('\n') + '\n';
}

function targets(): Emit[] {
  return [
    { rel: path.join('.devcontainer', 'codespaces', 'devcontainer.json'), text: devcontainerJson() },
    { rel: path.join('.devcontainer', 'codespaces', 'on-create.sh'), text: onCreateSh() },
  ];
}

const codespacesCommand: CommandSpec = {
  name: 'codespaces',
  summary: 'Write a Codespaces-oriented devcontainer under .devcontainer/codespaces/ with post-create script and onOpenCommand.',
  description:
    'Emits .devcontainer/codespaces/devcontainer.json — a second, selectable codespace configuration with the node:1 feature pinned to 22, remoteEnv for the artifacts dir, postCreateCommand running the bootstrap script, postStartCommand regenerating the report, and the Codespaces-specific onOpenCommand — plus the on-create.sh bootstrap (npm ci, .ta/ creation, tsc probe). Existing files are skipped unless --force.',
  usage: 'ta codespaces [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const files = targets();
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(files.map((f) => ({ path: path.join(ctx.config.root, f.rel), bytes: String(f.text.length) })));
      return 0;
    }
    let written = 0;
    for (const f of files) {
      const abs = path.join(ctx.config.root, f.rel);
      if (!force && (await exists(abs))) { ctx.log.info(`codespaces: skip ${f.rel} (exists; pass --force)`); continue; }
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, f.text, 'utf8');
      if (f.rel.endsWith('.sh')) { await fsp.chmod(abs, 0o755).catch(() => undefined); }
      ctx.log.info(`codespaces: write ${f.rel}`);
      written++;
    }
    ctx.log.info(`codespaces: ${written}/${files.length} file(s) — pick ".devcontainer/codespaces/devcontainer.json" when creating the codespace`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-codespaces',
  name: 'Codespaces Adapter',
  category: 'adapters',
  description: 'Emits a Codespaces-targeted devcontainer configuration (ta codespaces) under .devcontainer/codespaces/ with a post-create bootstrap script, pinned features, remote env, and the Codespaces-only onOpenCommand.',
  keywords: ['codespaces', 'devcontainer', 'github', 'onopen', 'postcreate'],
  features: [
    { id: 'adapter-codespaces:devcontainer-emit', name: 'Codespace devcontainer', description: 'Writes .devcontainer/codespaces/devcontainer.json — a second selectable configuration distinct from the default devcontainer.json — on the javascript-node:22 image, skipped without --force.', kind: 'command' },
    { id: 'adapter-codespaces:post-create', name: 'Post-create script', description: 'postCreateCommand runs .devcontainer/codespaces/on-create.sh (npm ci, .ta/ creation, tsc version probe), marked executable on emit.', kind: 'command' },
    { id: 'adapter-codespaces:features-pin', name: 'Features pin', description: 'Declares the ghcr.io/devcontainers/features/node:1 feature pinned to version 22 plus the git feature, and a remoteEnv TA_ARTIFACTS_DIR for the artifacts path.', kind: 'command' },
    { id: 'adapter-codespaces:on-open', name: 'On-open', description: 'Uses the Codespaces-specific onOpenCommand to open REPORT.md and postStartCommand to regenerate the report on every codespace start, with an additional codespaces customization hinting the opened file.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(codespacesCommand); } catch (err) { ctx.log.warn(`adapter-codespaces: registration failed: ${String(err)}`); }
  },
};

export default m;
