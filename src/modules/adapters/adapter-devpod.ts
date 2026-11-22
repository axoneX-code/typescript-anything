import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * adapter-devpod — `ta devpod` emits a DevPod workspace under .devpod/: a
 * devcontainer-format config consumed via `devpod up . --devcontainer-path
 * .devpod/devcontainer.json`, plus provider notes (docker local, ssh/k8s
 * fallback) and an image pin. Existing files are skipped without --force.
 */

interface Emit { rel: string; text: string }

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

function devcontainerJson(): string {
  return JSON.stringify(
    {
      name: 'typescript-anything (devpod)',
      image: 'docker.io/library/node:22-bookworm',
      features: { 'ghcr.io/devcontainers/features/git:1': {} },
      postCreateCommand: 'npm ci --no-audit --no-fund && mkdir -p .ta',
      postStartCommand: 'npx tsc --version',
      remoteEnv: { DEVPOD_WORKSPACE: '${containerWorkspaceFolder}' },
    },
    null,
    2,
  ) + '\n';
}

function readmeMd(): string {
  return [
    '# DevPod workspace — typescript-anything',
    '',
    'Bring this repo up with DevPod using the workspace-local devcontainer:',
    '',
    '```sh',
    'devpod up . --devcontainer-path .devpod/devcontainer.json',
    '```',
    '',
    '## Provider notes',
    '',
    '- Default provider: `docker` (local) — zero setup on a workstation with Docker.',
    '- Fallback: `devpod add provider <name>` for `ssh` or `kubernetes` providers, then re-run `devpod up .` with `--provider <name>`.',
    '- The devcontainer stays identical across providers; only the provider moves.',
    '',
    '## Images',
    '',
    '- Workspace image: `docker.io/library/node:22-bookworm` (pinned major, Debian).',
    '- The gate/typecheck run inside the workspace use this same image, so parity evidence is reproducible.',
    '',
    '## Tasks',
    '',
    '- `postCreateCommand`: `npm ci` and `.ta/` bootstrap.',
    '- `postStartCommand`: `npx tsc --version` sanity probe on every start.',
    '- Pipeline: `npx ta gate`, `npx ta replay && npx ta diff` from the workspace root.',
    '',
  ].join('\n') + '\n';
}

function targets(): Emit[] {
  return [
    { rel: path.join('.devpod', 'devcontainer.json'), text: devcontainerJson() },
    { rel: path.join('.devpod', 'README.md'), text: readmeMd() },
  ];
}

const devpodCommand: CommandSpec = {
  name: 'devpod',
  summary: 'Write a DevPod workspace under .devpod/ (devcontainer config + provider/image/tasks README).',
  description:
    'Emits .devpod/devcontainer.json (node:22-bookworm image, git feature, post-create install, post-start tsc probe, remoteEnv) meant for `devpod up . --devcontainer-path .devpod/devcontainer.json`, and .devpod/README.md documenting provider defaults (docker local, ssh/k8s fallback) and the task set. Existing files are skipped unless --force.',
  usage: 'ta devpod [--force] [--list]',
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
      if (!force && (await exists(abs))) { ctx.log.info(`devpod: skip ${f.rel} (exists; pass --force)`); continue; }
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, f.text, 'utf8');
      ctx.log.info(`devpod: write ${f.rel}`);
      written++;
    }
    ctx.log.info(`devpod: ${written}/${files.length} file(s) — start with: devpod up . --devcontainer-path .devpod/devcontainer.json`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-devpod',
  name: 'DevPod Adapter',
  category: 'adapters',
  description: 'Emits a DevPod workspace (ta devpod): a .devpod/devcontainer.json consumed via devpod up --devcontainer-path, plus provider, image and task notes so the pipeline runs identically on local Docker, ssh, or Kubernetes providers.',
  keywords: ['devpod', 'devcontainer', 'workspace', 'provider', 'docker'],
  features: [
    { id: 'adapter-devpod:workspace-emit', name: 'Workspace emit', description: 'Writes .devpod/devcontainer.json, a workspace-local devcontainer started with `devpod up . --devcontainer-path .devpod/devcontainer.json`, distinct from the default .devcontainer/ config.', kind: 'command' },
    { id: 'adapter-devpod:provider-notes', name: 'Provider notes', description: '.devpod/README.md pins the provider story: docker local by default, ssh/kubernetes via `devpod add provider`, same devcontainer across providers.', kind: 'command' },
    { id: 'adapter-devpod:image-pins', name: 'Image pins', description: 'The workspace image is pinned to docker.io/library/node:22-bookworm so gate/typecheck evidence is reproducible across machines.', kind: 'command' },
    { id: 'adapter-devpod:tasks', name: 'Tasks', description: 'postCreateCommand runs npm ci and creates .ta/, postStartCommand runs an npx tsc --version probe, and the README lists the pipeline tasks run from the workspace root.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(devpodCommand); } catch (err) { ctx.log.warn(`adapter-devpod: registration failed: ${String(err)}`); }
  },
};

export default m;
