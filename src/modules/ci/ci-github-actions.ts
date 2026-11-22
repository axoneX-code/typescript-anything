import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ci-github-actions — `ta ci-github` generates .github/workflows/ta-matrix.yml:
 * an OS × Node matrix workflow that runs the ta record → replay → diff → gate
 * pipeline with workflow-level concurrency cancellation, a deterministic npm
 * cache key derived from the lockfile, and per-matrix-leg .ta/ artifact upload.
 */

const DEFAULT_NODES = [18, 20, 22];
const KNOWN_OSES = ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04', 'macos-latest', 'macos-14', 'windows-latest'];

function nodeList(raw: unknown): number[] {
  if (typeof raw !== 'string') return DEFAULT_NODES.slice();
  const out: number[] = [];
  for (const part of raw.split(',')) {
    const n = Number.parseInt(part.trim(), 10);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  }
  return out.length > 0 ? out : DEFAULT_NODES.slice();
}

function osList(raw: unknown): string[] {
  if (typeof raw !== 'string') return ['ubuntu-latest'];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const os = part.trim();
    if (os && !out.includes(os)) out.push(os);
  }
  return out.length > 0 ? out : ['ubuntu-latest'];
}

function maxParallel(raw: unknown, oses: string[]): number {
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const n = Number.parseInt(raw.trim(), 10);
    if (n > 0) return n;
  }
  return oses.length;
}

function workflowYml(oses: string[], nodes: number[], parallel: number): string {
  const oldest = Math.min(...nodes);
  const lines: string[] = [
    '# .github/workflows/ta-matrix.yml — emitted by typescript-anything (`ta ci-github`).',
    `# ${oses.length} os × ${nodes.length} node matrix legs run record → replay → diff → gate.`,
    'name: ta-matrix',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    'permissions:',
    '  contents: read',
    'concurrency:',
    '  group: ${{ github.workflow }}-${{ github.ref }}',
    '  cancel-in-progress: true',
    'jobs:',
    '  ta-matrix:',
    '    runs-on: ${{ matrix.os }}',
    '    strategy:',
    '      fail-fast: false',
    `      max-parallel: ${parallel}`,
    '      matrix:',
    `        os: [${oses.join(', ')}]`,
    `        node: [${nodes.join(', ')}]`,
  ];
  if (oses.includes('windows-latest') && nodes.includes(oldest)) {
    lines.push('        exclude:', '          - os: windows-latest', `            node: ${oldest}`);
  }
  lines.push(
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: ${{ matrix.node }}',
    '          cache: npm',
    '          cache-dependency-path: package-lock.json',
    '      - name: install',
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
    '          name: ta-artifacts-${{ matrix.os }}-node-${{ matrix.node }}',
    '          path: .ta/',
    '          retention-days: 7',
    '          if-no-files-found: warn',
    '',
  );
  return lines.join('\n');
}

const ciGithubCommand: CommandSpec = {
  name: 'ci-github',
  summary: 'Generate .github/workflows/ta-matrix.yml — OS × Node matrix running record/replay/diff/gate with cache, concurrency, and artifacts.',
  description:
    'Emits a GitHub Actions workflow with a strategy matrix over os × node (fail-fast: false, max-parallel), a workflow-level concurrency group that cancels superseded runs on the same ref, actions/setup-node npm caching keyed on package-lock.json, and per-leg .ta/ artifact upload with 7-day retention. Refuses to overwrite an existing workflow without --force.',
  usage: 'ta ci-github [--node 18,20,22] [--os ubuntu-latest,macos-latest] [--max-parallel 8] [--out ta-matrix.yml] [--force]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const nodes = nodeList(args.flags.node);
      const oses = osList(args.flags.os);
      const parallel = maxParallel(args.flags['max-parallel'], oses);
      for (const os of oses) {
        if (!KNOWN_OSES.includes(os)) ctx.log.warn(`ci-github: os '${os}' is not in the known-runner table — verify the label exists on GitHub`);
      }
      const rawName = typeof args.flags.out === 'string' ? args.flags.out.trim() : '';
      const safe = rawName ? rawName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') : '';
      const fileName = safe || 'ta-matrix.yml';
      const out = path.join(ctx.config.root, '.github', 'workflows', fileName);
      let exists = false;
      try {
        await fsp.access(out);
        exists = true;
      } catch {
        /* not written yet */
      }
      const force = args.flags.force === true || args.flags.force === 'true';
      if (exists && !force) {
        ctx.log.error(`ci-github: ${out} already exists — pass --force to overwrite`);
        return 2;
      }
      const legs = oses.length * nodes.length;
      const body = workflowYml(oses, nodes, parallel);
      const tmp = `${out}.tmp`;
      await fsp.mkdir(path.dirname(out), { recursive: true });
      await fsp.writeFile(tmp, body, 'utf8');
      await fsp.rename(tmp, out);
      ctx.log.table([{ os: oses.join(', '), node: nodes.join(', '), legs, 'max-parallel': parallel, file: fileName }]);
      ctx.log.info(`ci-github: wrote ${out} — ${legs} matrix legs, concurrency cancel-in-progress, npm cache keyed on package-lock.json`);
      if (exists) ctx.log.warn('ci-github: overwrote an existing workflow (--force)');
      return 0;
    } catch (err) {
      ctx.log.error(`ci-github: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'ci-github-actions',
  name: 'GitHub Actions',
  category: 'ci',
  description: 'Generates a GitHub Actions matrix workflow (ta ci-github) running the ta record → replay → diff → gate pipeline across an os × node strategy with lockfile-keyed npm caching, concurrency cancellation, and per-leg .ta/ artifact upload.',
  keywords: ['github-actions', 'workflow', 'matrix', 'concurrency', 'cache', 'artifacts'],
  features: [
    { id: 'ci-github-actions:matrix', name: 'Matrix strategy', description: 'Emits strategy.matrix over os × node with fail-fast: false, a max-parallel cap, and a windows-latest × oldest-node exclude leg.', kind: 'command' },
    { id: 'ci-github-actions:cache-keys', name: 'Cache keys', description: 'actions/setup-node runs with cache: npm and cache-dependency-path pinned to package-lock.json, so the cache key derives from lockfile content.', kind: 'command' },
    { id: 'ci-github-actions:concurrency', name: 'Concurrency', description: 'Workflow-level concurrency group ${{ github.workflow }}-${{ github.ref }} with cancel-in-progress: true kills superseded runs on the same ref.', kind: 'command' },
    { id: 'ci-github-actions:artifacts', name: 'Artifacts', description: 'Each leg uploads .ta/ via actions/upload-artifact@v4 with a per-matrix-leg name, retention-days: 7, if-no-files-found: warn, and if: always() so evidence survives gate failures.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(ciGithubCommand);
  },
};

export default m;
