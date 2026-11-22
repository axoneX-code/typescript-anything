import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function settingsJson(): string {
  return JSON.stringify(
    {
      'typescript.tsdk': 'node_modules/typescript/lib',
      'typescript.enablePromptUseWorkspaceTsdk': true,
      'typescript.preferences.includePackageLibraryAutoImports': false,
      'editor.formatOnSave': true,
      'editor.codeActionsOnSave': { 'source.organizeImports': 'explicit' },
    },
    null,
    2,
  ) + '\n';
}

function extensionsJson(): string {
  return JSON.stringify(
    {
      recommendations: ['dbaeumer.vscode-eslint', 'ms-vscode.vscode-typescript-next'],
    },
    null,
    2,
  ) + '\n';
}

const emitVscode: CommandSpec = {
  name: 'emit-vscode',
  summary: 'Write .vscode/settings.json and .vscode/extensions.json for the workspace TypeScript setup.',
  description:
    'Emits editor settings pointing typescript.tsdk at the workspace node_modules/typescript/lib, enabling format-on-save, and disabling package-library auto-imports explicitly; plus an extension recommendations file. Refuses to overwrite either file without --force.',
  usage: 'ta emit-vscode [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const targets: Array<[string, string]> = [
      ['.vscode/settings.json', settingsJson()],
      ['.vscode/extensions.json', extensionsJson()],
    ];
    const existing: string[] = [];
    for (const [rel] of targets) {
      try {
        await fsp.access(path.join(root, rel));
        existing.push(rel);
      } catch { /* file absent */ }
    }
    if (existing.length > 0 && !force) {
      ctx.log.error(`${existing.join(' and ')} already exist${existing.length > 1 ? '' : 's'} — pass --force to overwrite`);
      return 2;
    }
    for (const [rel, body] of targets) {
      await atomicWrite(path.join(root, rel), body);
      ctx.log.info(`wrote ${rel}`);
    }
    ctx.log.info('vscode workspace ready: tsdk = node_modules/typescript/lib, formatOnSave on, package-library auto-imports off');
    return 0;
  },
};

const m: Module = {
  id: 'adapter-vscode',
  name: 'VSCode Workspace Adapter',
  category: 'adapters',
  description: 'Emits .vscode/settings.json (workspace TypeScript SDK, format-on-save, explicit auto-import policy) and extension recommendations.',
  keywords: ['vscode', 'settings', 'tsdk', 'format-on-save', 'extensions'],
  features: [
    { id: 'adapter-vscode:settings-emit', name: 'Settings emit', description: 'ta emit-vscode writes .vscode/settings.json atomically, refusing to overwrite existing settings without --force (exit 2).', kind: 'command' },
    { id: 'adapter-vscode:tsdk-path', name: 'TS SDK path', description: 'typescript.tsdk points at node_modules/typescript/lib (with enablePromptUseWorkspaceTsdk) so the workspace TypeScript, not the bundled one, powers IntelliSense.', kind: 'command' },
    { id: 'adapter-vscode:format-on-save', name: 'Format on save', description: 'editor.formatOnSave is on and source.organizeImports runs as an explicit code action on save.', kind: 'command' },
    { id: 'adapter-vscode:ext-recommend', name: 'Ext recommend', description: '.vscode/extensions.json recommends dbaeumer.vscode-eslint and ms-vscode.vscode-typescript-next for every contributor opening the workspace.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitVscode);
  },
};

export default m;
