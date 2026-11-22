import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

function workflowYml(): string {
  const lines: string[] = [
    '# .github/workflows/ta-verify.yml — emitted by typescript-anything (`ta emit-ci-github`).',
    '# Record → replay → diff → gate on a Node matrix; artifacts from .ta/ are uploaded per run.',
    'name: ta-verify',
    'on: [push, pull_request]',
    'jobs:',
    '  ta-verify:',
    '    runs-on: ubuntu-latest',
    '    strategy:',
    '      fail-fast: false',
    '      matrix:',
    '        node: [18, 20, 22, 24]',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: ${{ matrix.node }}',
    '          cache: npm',
    '      - name: install (npm ci)',
    '        run: npm ci',
    '      - name: ta record',
    '        run: npx ta record',
    '      - name: ta replay',
    '        run: npx ta replay',
    '      - name: ta diff',
    '        run: npx ta diff',
    '      - name: ta gate',
    '        run: npx ta gate',
    '      - name: upload .ta artifacts',
    '        if: always()',
    '        uses: actions/upload-artifact@v4',
    '        with:',
    '          name: ta-artifacts-node-${{ matrix.node }}',
    '          path: .ta/',
    '          if-no-files-found: warn',
    '',
  ];
  return lines.join('\n');
}

const emitCiGithub: CommandSpec = {
  name: 'emit-ci-github',
  summary: 'Write .github/workflows/ta-verify.yml — record/replay/diff/gate on a Node matrix with artifact upload.',
  description:
    'Emits a GitHub Actions workflow triggered on push and pull_request, running the ta record/replay/diff/gate skeleton on a node [18, 20, 22, 24] matrix and uploading .ta/ artifacts per run. Refuses to overwrite an existing workflow without --force.',
  usage: 'ta emit-ci-github [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.github', 'workflows', 'ta-verify.yml');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.github/workflows/ta-verify.yml already exists — pass --force to overwrite');
      return 2;
    }
    await atomicWrite(out, workflowYml());
    ctx.log.info('wrote .github/workflows/ta-verify.yml (node matrix 18/20/22/24, record→replay→diff→gate, .ta/ artifacts)');
    return 0;
  },
};

const m: Module = {
  id: 'adapter-ci-github',
  name: 'GitHub Actions CI Adapter',
  category: 'adapters',
  description: 'Emits a GitHub Actions workflow running the ta record/replay/diff/gate skeleton on a Node 18-24 matrix with .ta/ artifact upload.',
  keywords: ['github-actions', 'ci', 'workflow', 'matrix', 'artifacts'],
  features: [
    { id: 'adapter-ci-github:workflow-emit', name: 'Workflow emit', description: 'ta emit-ci-github writes .github/workflows/ta-verify.yml atomically, refusing to overwrite an existing workflow without --force (exit 2).', kind: 'command' },
    { id: 'adapter-ci-github:node-matrix', name: 'Node matrix', description: 'The job runs fail-fast:false on a node matrix [18, 20, 22, 24] with npm dependency caching, so behavior is verified across the supported Node line.', kind: 'command' },
    { id: 'adapter-ci-github:gate-step', name: 'Gate step', description: 'The skeleton runs npx ta record → ta replay → ta diff → ta gate in order on every matrix leg after checkout and npm ci.', kind: 'command' },
    { id: 'adapter-ci-github:artifact-upload', name: 'Artifact upload', description: 'An if:always() actions/upload-artifact@v4 step uploads .ta/ per matrix leg as ta-artifacts-node-<version>, tolerating a missing directory with if-no-files-found: warn.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitCiGithub);
  },
};

export default m;
