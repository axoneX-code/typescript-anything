import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { readJson } from '../../util.js';

type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; samples?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

/** Nearest-rank percentile over a raw (unsorted) pass array, matching `ta bench`. */
function pctAt(passMs: number[], p: number): number {
  const s = [...passMs].sort((a, b) => a - b);
  if (!s.length) return 0;
  const i = Math.min(s.length - 1, Math.floor(p * s.length));
  return s[i];
}

const fmt = (v: number): string => v.toFixed(3);

const percentilesReporter: ReporterSection = {
  id: 'bench-percentiles',
  title: 'Latency percentiles',
  order: 620,
  description: 'p50/p90/p95/p99/max latency of original vs ported with absolute and relative delta columns.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b || !a.passMs?.length || !b.passMs?.length) {
      return '_No bench data — run `ta bench` to generate bench.json with passMs arrays._';
    }
    const rows: Array<{ label: string; a: number; b: number }> = [
      { label: 'p50', a: pctAt(a.passMs, 0.5), b: pctAt(b.passMs, 0.5) },
      { label: 'p90', a: pctAt(a.passMs, 0.9), b: pctAt(b.passMs, 0.9) },
      { label: 'p95', a: pctAt(a.passMs, 0.95), b: pctAt(b.passMs, 0.95) },
      { label: 'p99', a: pctAt(a.passMs, 0.99), b: pctAt(b.passMs, 0.99) },
      { label: 'max', a: Math.max(...a.passMs), b: Math.max(...b.passMs) },
    ];
    const lines: string[] = [];
    lines.push('### Latency percentiles');
    lines.push('');
    lines.push(`Per-pass latency for unit \`${bench?.unit ?? 'mixed'}\` — lower is better; deltas are ported minus original.`);
    lines.push('');
    lines.push('| percentile | original (ms) | ported (ms) | delta (ms) | delta (%) |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const r of rows) {
      const d = r.b - r.a;
      const dp = r.a > 0 ? ((r.b - r.a) / r.a) * 100 : 0;
      const sign = d >= 0 ? '+' : '';
      lines.push(`| ${r.label} | ${fmt(r.a)} | ${fmt(r.b)} | ${sign}${fmt(d)} | ${sign}${dp.toFixed(1)}% |`);
    }
    const p95 = rows[2];
    lines.push('');
    if (p95 && p95.b > p95.a) {
      lines.push(`p95 regressed by ${(p95.b - p95.a).toFixed(3)}ms — the ported tail latency is worse than the original.`);
    } else if (p95) {
      lines.push(`p95 improved by ${(p95.a - p95.b).toFixed(3)}ms — the ported tail latency beats the original.`);
    }
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'bench-percentiles',
  name: 'Bench Percentiles',
  category: 'bench',
  description: 'Report section rendering p50/p90/p95/p99/max latency percentiles of original vs ported with delta columns.',
  keywords: ['bench', 'percentile', 'p95', 'p99', 'latency', 'report'],
  features: [
    { id: 'bench-percentiles:p50-p99', name: 'p50 to p99 rows', description: 'Computes p50, p90, p95 and p99 per side from the raw passMs arrays in bench.json.', kind: 'report' },
    { id: 'bench-percentiles:delta-column', name: 'Delta columns', description: 'Absolute (ms) and relative (%) delta columns comparing ported against original at every percentile.', kind: 'report' },
    { id: 'bench-percentiles:max-track', name: 'Max tracking', description: 'Includes the worst-case max pass row and a plain-language verdict line on the p95 tail.', kind: 'report' },
    { id: 'bench-percentiles:percentile-table', name: 'Percentile table', description: 'Renders the whole comparison as a markdown table inside the generated report.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(percentilesReporter);
  },
};

export default m;
