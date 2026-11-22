import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { readJson, humanBytes } from '../../util.js';

type Side = { name: string; perOpMs: number; p50: number; p95: number; heapDelta: number };
type BenchFile = {
  generatedAt?: string; unit?: string; samples?: number; warmup?: number;
  speedup?: number | null; original?: Side; ported?: Side;
};

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const us = (ms: number): string => (ms * 1000).toFixed(2);
const ms = (v: number): string => v.toFixed(2);

const tableReporter: ReporterSection = {
  id: 'bench-table',
  title: 'Benchmark table',
  order: 610,
  description: 'Renders the full bench comparison table (impl / per-op / p50 / p95 / heap) with aligned columns and a speedup row.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b) return '_No bench data — run `ta bench` to fill the benchmark table._';
    const header = ['impl', 'per-op (us)', 'p50 (ms)', 'p95 (ms)', 'heap'];
    const rows = [
      [a.name, us(a.perOpMs), ms(a.p50), ms(a.p95), humanBytes(a.heapDelta)],
      [b.name, us(b.perOpMs), ms(b.p50), ms(b.p95), humanBytes(b.heapDelta)],
    ];
    const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
    const renderRow = (cells: string[], leftAlignFirst: boolean): string =>
      cells.map((c, i) => (leftAlignFirst && i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join(' | ');
    const lines: string[] = [];
    lines.push('### Benchmark table');
    lines.push('');
    lines.push(`| ${renderRow(header, true)} |`);
    lines.push(`| ${widths.map((w) => '-'.repeat(w)).join(' | ')} |`);
    for (const r of rows) lines.push(`| ${renderRow(r, true)} |`);
    lines.push('');
    const speedup = typeof bench?.speedup === 'number' ? bench.speedup : null;
    if (speedup !== null && speedup >= 1) {
      lines.push(`Speedup: **${speedup.toFixed(2)}x** — original ${us(a.perOpMs)}us -> ported ${us(b.perOpMs)}us per op.`);
    } else if (speedup !== null) {
      lines.push(`Slowdown: **${(1 / speedup).toFixed(2)}x** — original ${us(a.perOpMs)}us -> ported ${us(b.perOpMs)}us per op.`);
    } else {
      lines.push('Speedup: not computable from this run (ported per-op is zero or missing).');
    }
    lines.push('');
    lines.push(
      `_Generated ${bench?.generatedAt ?? 'n/a'} - unit \`${bench?.unit ?? 'mixed'}\` - ` +
        `${bench?.samples ?? '?'} samples, ${bench?.warmup ?? '?'} warmup passes - source: .ta/bench.json_`,
    );
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'bench-table-render',
  name: 'Bench Table Render',
  category: 'bench',
  description: 'Renders the full benchmark comparison as an aligned markdown table with a speedup row and a provenance footer.',
  keywords: ['bench', 'table', 'markdown', 'report', 'render'],
  features: [
    { id: 'bench-table-render:markdown-table', name: 'Markdown table', description: 'Full impl / per-op / p50 / p95 / heap comparison rendered as a markdown table in the generated report.', kind: 'report' },
    { id: 'bench-table-render:align-columns', name: 'Aligned columns', description: 'Column widths are computed from header and cells; text columns pad right, numeric columns pad left for readable raw markdown.', kind: 'utility' },
    { id: 'bench-table-render:speedup-row', name: 'Speedup row', description: 'A dedicated line under the table reports the speedup (or slowdown) with both per-op figures in microseconds.', kind: 'report' },
    { id: 'bench-table-render:footer-note', name: 'Footer note', description: 'Footer states generation timestamp, unit, sample/warmup counts, and the artifact source for auditability.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(tableReporter);
  },
};

export default m;
