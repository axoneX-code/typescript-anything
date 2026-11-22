import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function devcontainerJson(): string {
  return JSON.stringify(
    {
      name: 'typescript-anything devcontainer',
      image: 'mcr.microsoft.com/devcontainers/javascript-node:22',
      forwardPorts: [],
      postCreateCommand: 'npm install',
      features: {
        'ghcr.io/devcontainers/features/node:1': { version: '22' },
      },
      customizations: {
        vscode: {
          extensions: ['dbaeumer.vscode-eslint', 'ms-vscode.vscode-typescript-next'],
          settings: {
            'typescript.tsdk': 'node_modules/typescript/lib',
          },
        },
      },
    },
    null,
    2,
  ) + '\n';
}

const emitDevcontainer: CommandSpec = {
  name: 'emit-devcontainer',
  summary: 'Write .devcontainer/devcontainer.json — Node 22 image, npm install on create, lint/TS extensions.',
  description:
    'Emits a devcontainer definition using the javascript-node:22 base image, an explicit Node feature pinned to 22, no forwarded ports, postCreateCommand npm install, and the ESLint + next-TypeScript extension ids. Refuses to overwrite an existing devcontainer.json without --force.',
  usage: 'ta emit-devcontainer [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.devcontainer', 'devcontainer.json');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.devcontainer/devcontainer.json already exists — pass --force to overwrite');
      return 2;
    }
    await atomicWrite(out, devcontainerJson());
    ctx.log.info('wrote .devcontainer/devcontainer.json (node 22 image + feature, postCreateCommand npm install, eslint/typescript-next extensions)');
    return 0;
  },
};

const m: Module = {
  id: 'adapter-devcontainer',
  name: 'Devcontainer Adapter',
  category: 'adapters',
  description: 'Emits a .devcontainer/devcontainer.json on the Node 22 javascript-node image with npm-install post-create and lint/TS extension recommendations.',
  keywords: ['devcontainer', 'vscode', 'codespaces', 'node', 'docker'],
  features: [
    { id: 'adapter-devcontainer:devcontainer-emit', name: 'Devcontainer emit', description: 'ta emit-devcontainer writes .devcontainer/devcontainer.json atomically, refusing to overwrite an existing definition without --force (exit 2).', kind: 'command' },
    { id: 'adapter-devcontainer:node-image', name: 'Node image', description: 'Uses mcr.microsoft.com/devcontainers/javascript-node:22 as the base image, reinforced by the ghcr.io/devcontainers/features/node:1 feature pinned to version 22; forwardPorts stays empty (nothing to expose).', kind: 'command' },
    { id: 'adapter-devcontainer:postcreate-install', name: 'Post-create install', description: 'postCreateCommand runs npm install so the container boots with dependencies (and the workspace TypeScript SDK) present.', kind: 'command' },
    { id: 'adapter-devcontainer:extensions-list', name: 'Extensions list', description: 'customizations.vscode.extensions recommends dbaeumer.vscode-eslint and ms-vscode.vscode-typescript-next, with typescript.tsdk pre-set to node_modules/typescript/lib.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitDevcontainer);
  },
};

export default m;
