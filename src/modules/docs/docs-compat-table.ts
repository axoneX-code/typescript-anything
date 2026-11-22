import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * docs-compat-table — a report section rendering a runtime support matrix:
 * columns are the `node:` builtins this codebase actually imports (scanned
 * live from src/ with usage counts), rows are runtimes (node 18/20/22/24,
 * bun, deno), cells carry a support grade with a legend, and the whole
 * matrix is also exported as a CSV block.
 */

type Grade = '✓' | '△' | '✗';

/** Support knowledge base: per node: builtin, a grade per runtime. */
const SUPPORT: Record<string, Record<string, Grade>> = {
  fs: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  path: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  events: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  util: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  stream: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  url: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  os: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  zlib: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '△' },
  http: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✓' },
  crypto: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '△' },
  child_process: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '△' },
  readline: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '△' },
  worker_threads: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✗' },
  vm: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '✗' },
  test: { n18: '△', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
  perf_hooks: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
  inspector: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✗', deno: '✗' },
  assert: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '△' },
  sqlite: { n18: '✗', n20: '✗', n22: '△', n24: '✓', bun: '✗', deno: '✗' },
  net: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
  tls: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
  dgram: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✗', deno: '✗' },
  async_hooks: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
  module: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✓', deno: '△' },
  repl: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✗', deno: '✗' },
  cluster: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✗', deno: '✗' },
  http2: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '✗', deno: '✗' },
  diagnostics_channel: { n18: '✓', n20: '✓', n22: '✓', n24: '✓', bun: '△', deno: '✗' },
};

const RUNTIMES: Array<{ key: string; label: string }> = [
  { key: 'n18', label: 'node 18' },
  { key: 'n20', label: 'node 20' },
  { key: 'n22', label: 'node 22' },
  { key: 'n24', label: 'node 24' },
  { key: 'bun', label: 'bun' },
  { key: 'deno', label: 'deno' },
];

const CSV_GRADE: Record<string, string> = { '✓': 'full', '△': 'partial', '✗': 'none' };

async function scanImports(root: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  const srcDir = path.join(root, 'src');
  const importRe = /(?:from\s+|require\()\s*['"]node:([a-z_]+)['"]/g;
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.ta') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && /\.(?:ts|js|mjs|cjs)$/.test(e.name)) {
        let text: string;
        try {
          text = await fsp.readFile(p, 'utf8');
        } catch {
          continue;
        }
        let m: RegExpExecArray | null;
        while ((m = importRe.exec(text)) !== null) {
          counts.set(m[1] ?? '', (counts.get(m[1] ?? '') ?? 0) + 1);
        }
      }
    }
  };
  await walk(srcDir);
  return counts;
}

const compatSection: ReporterSection = {
  id: 'docs-compat-table',
  title: 'Runtime compatibility',
  order: 640,
  description: 'node: builtin usage (live-scanned from src/) crossed with per-runtime support grades, plus a CSV export of the same matrix.',
  render: async (rctx): Promise<string> => {
    try {
      const counts = await scanImports(rctx.projectRoot);
      if (counts.size === 0) {
        return '_No `node:` builtin imports found under src/ — the compat matrix is empty (run inside the ported project)._\n';
      }
      const ranked = [...counts.entries()].sort((x, y) => y[1] - x[1]).slice(0, 12);
      const hidden = counts.size - ranked.length;
      const out: string[] = [];
      out.push('### Runtime compatibility', '');
      out.push(`_Columns are \`node:\` builtins actually imported by this codebase (${ranked.length}${hidden > 0 ? ` of ${counts.size}, top by usage` : ''}); rows are runtimes. Scanned live from \`src/\`._`, '');
      out.push('| runtime | ' + ranked.map(([mod, n]) => `${mod} (${n})`).join(' | ') + ' |');
      out.push('| --- | ' + ranked.map(() => '---').join(' | ') + ' |');
      for (const rt of RUNTIMES) {
        const cells = ranked.map(([mod]) => {
          const grade = SUPPORT[mod]?.[rt.key];
          return grade ?? '?';
        });
        out.push(`| ${rt.label} | ${cells.join(' | ')} |`);
      }
      out.push('');
      out.push('_Legend: ✓ supported · △ partial/experimental · ✗ unsupported · ? outside the bundled support knowledge base._');
      if (hidden > 0) out.push(`_+${hidden} more imported builtins not shown (lowest usage) — see the CSV block for the full set._`);
      out.push('');
      out.push('```csv');
      out.push('runtime,' + ranked.map(([mod]) => mod).join(','));
      for (const rt of RUNTIMES) {
        const cells = ranked.map(([mod]) => CSV_GRADE[SUPPORT[mod]?.[rt.key] ?? ''] ?? 'unknown');
        out.push(rt.label.replace(' ', '') + ',' + cells.join(','));
      }
      out.push('```');
      out.push('');
      return out.join('\n');
    } catch (err) {
      return `_Runtime compatibility matrix unavailable: ${err instanceof Error ? err.message : String(err)}_\n`;
    }
  },
};

const m: Module = {
  id: 'docs-compat-table',
  name: 'Compat Table',
  category: 'docs',
  description: 'Adds a runtime compatibility matrix to the report: node: builtins actually used by the codebase as columns, node 18/20/22/24 plus bun and deno as rows, graded cells with a legend, and a CSV export.',
  keywords: ['compatibility', 'runtimes', 'matrix', 'node', 'bun', 'deno'],
  features: [
    { id: 'docs-compat-table:runtime-rows', name: 'Runtime rows', description: 'Six runtime rows — node 18, 20, 22, 24, bun, and deno — graded per builtin from a bundled support knowledge base.', kind: 'report' },
    { id: 'docs-compat-table:feature-cols', name: 'Feature columns', description: 'Columns are the node: builtins the codebase really imports, counted live from src/ during report rendering and ranked by usage (top 12, overflow noted).', kind: 'report' },
    { id: 'docs-compat-table:legend', name: 'Legend', description: 'A legend line explains every cell grade: ✓ full support, △ partial/experimental, ✗ unsupported, and ? for builtins outside the knowledge base.', kind: 'report' },
    { id: 'docs-compat-table:csv', name: 'CSV export', description: 'The same matrix is re-rendered as a fenced csv block with ascii-safe grades (full/partial/none/unknown) for spreadsheets and diffs.', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(compatSection);
    } catch {
      ctx.log.warn('docs-compat-table: reporter registration failed — skipping');
    }
  },
};

export default m;
