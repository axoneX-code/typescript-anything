import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

/** Minimal view of .ta/bench.json (side shape produced by `ta bench`). */
type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; samples?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((acc, x) => acc + (x - m) * (x - m), 0) / (xs.length - 1));
};
/** Linear-interpolated quantile of an unsorted sample set. */
const quantile = (xs: number[], q: number): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
};
const median = (xs: number[]): number => quantile(xs, 0.5);
const mad = (xs: number[]): number => {
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
};
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

type SideStats = {
  impl: string; n: number; meanMs: number; stddevMs: number; cvPct: number; madMs: number;
  q1Ms: number; q3Ms: number; iqrMs: number; minMs: number; maxMs: number; outliers: number;
};

function statsFor(side: Side): SideStats {
  const xs = (side.passMs ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const q1 = quantile(xs, 0.25);
  const q3 = quantile(xs, 0.75);
  const iqr = q3 - q1;
  const fenceLo = q1 - 1.5 * iqr;
  const fenceHi = q3 + 1.5 * iqr;
  const m = mean(xs);
  const sd = stdev(xs);
  return {
    impl: side.name,
    n: xs.length,
    meanMs: r3(m),
    stddevMs: r3(sd),
    cvPct: m > 0 ? r3((sd / m) * 100) : 0,
    madMs: r3(mad(xs)),
    q1Ms: r3(q1),
    q3Ms: r3(q3),
    iqrMs: r3(iqr),
    minMs: xs.length ? r3(Math.min(...xs)) : 0,
    maxMs: xs.length ? r3(Math.max(...xs)) : 0,
    outliers: xs.filter((v) => v < fenceLo || v > fenceHi).length,
  };
}

const tableRow = (s: SideStats): Record<string, unknown> => ({
  impl: s.impl,
  n: s.n,
  'mean(ms)': s.meanMs,
  'stddev(ms)': s.stddevMs,
  'CV%': s.cvPct,
  'MAD(ms)': s.madMs,
  'IQR(ms)': s.iqrMs,
  'range(ms)': `${s.minMs}-${s.maxMs}`,
  outliers: s.outliers,
});

const benchStatsCommand: CommandSpec = {
  name: 'bench-stats',
  summary: 'Descriptive statistics (mean/stddev/CV/MAD/IQR + outlier flags) over bench.json pass times.',
  usage: 'ta bench-stats',
  run: async (_args, ctx: CliContext) => {
    const bench = await readBench(ctx.config.artifactsDir);
    if (!bench?.original || !bench?.ported) {
      ctx.log.error('no bench.json with both sides — run `ta bench` first');
      return 2;
    }
    const original = statsFor(bench.original);
    const ported = statsFor(bench.ported);
    ctx.log.table([tableRow(original), tableRow(ported)]);
    for (const s of [original, ported]) {
      if (s.n === 0) {
        ctx.log.warn(`${s.impl}: no usable passMs samples in bench.json`);
        continue;
      }
      if (s.cvPct > 10) ctx.log.warn(`${s.impl}: CV ${s.cvPct.toFixed(1)}% — noisy run; raise --samples or control GC (ta bench-gc)`);
      if (s.outliers > 0) ctx.log.warn(`${s.impl}: ${s.outliers} pass(es) beyond the 1.5x IQR fences flagged as outliers`);
    }
    const out = {
      generatedAt: nowIso(),
      unit: bench.unit ?? 'mixed',
      samples: bench.samples ?? null,
      original,
      ported,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-stats.json'), out);
    ctx.log.info(`bench-stats.json written — mean original ${original.meanMs}ms vs ported ${ported.meanMs}ms`);
    return 0;
  },
};

const m: Module = {
  id: 'bench-statistics',
  name: 'Bench Statistics',
  category: 'bench',
  description: 'Computes mean/stddev/CV/MAD/IQR descriptive statistics over bench.json pass times and flags IQR outliers.',
  keywords: ['bench', 'statistics', 'variance', 'iqr', 'mad', 'outlier'],
  features: [
    { id: 'bench-statistics:mean-stddev', name: 'Mean and stddev', description: 'Arithmetic mean and sample standard deviation of per-pass times for both implementations, written to bench-stats.json.', kind: 'utility' },
    { id: 'bench-statistics:cv-mad', name: 'CV and MAD', description: 'Coefficient of variation (stddev/mean) and median absolute deviation as robust noise measures; CV>10% warns about run noise.', kind: 'utility' },
    { id: 'bench-statistics:iqr-range', name: 'IQR and range', description: 'Inter-quartile range plus min/max of the pass distribution using linear-interpolated quartiles.', kind: 'utility' },
    { id: 'bench-statistics:outliers-flag', name: 'IQR outlier flags', description: 'Passes outside the 1.5x IQR fences are counted per side and surfaced as warnings in the bench-stats output.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerCommand(benchStatsCommand);
  },
};

export default m;
