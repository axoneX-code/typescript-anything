import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; original?: Side; ported?: Side };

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
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

type FlaggedPass = { pass: number; ms: number; z: number };
type SideOutliers = {
  impl: string; n: number; flagged: FlaggedPass[];
  meanMs: number; trimmedMeanMs: number;
  grubbsG: number; grubbsCrit: number; grubbsSuspect: boolean;
};

function analyzeSide(side: Side): SideOutliers {
  const xs = (side.passMs ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const m = mean(xs);
  const sd = stdev(xs);
  const flagged: FlaggedPass[] = [];
  let maxAbsZ = 0;
  if (sd > 0) {
    xs.forEach((v, i) => {
      const z = (v - m) / sd;
      if (Math.abs(z) > maxAbsZ) maxAbsZ = Math.abs(z);
      if (Math.abs(z) > 3) flagged.push({ pass: i, ms: r3(v), z: r3(z) });
    });
  }
  const kept = sd > 0 ? xs.filter((v) => Math.abs((v - m) / sd) <= 3) : xs;
  const trimmedMean = kept.length ? mean(kept) : m;
  // grubbs-lite: single most-extreme standardized deviation vs a conservative
  // log-adjusted critical value (approximation of the two-sided Grubbs test).
  const crit = 3 + 0.5 * Math.log10(Math.max(xs.length, 2));
  return {
    impl: side.name,
    n: xs.length,
    flagged,
    meanMs: r3(m),
    trimmedMeanMs: r3(trimmedMean),
    grubbsG: r3(maxAbsZ),
    grubbsCrit: r3(crit),
    grubbsSuspect: maxAbsZ > crit,
  };
}

const row = (s: SideOutliers): Record<string, unknown> => ({
  impl: s.impl,
  n: s.n,
  'mean(ms)': s.meanMs,
  'trimmed-mean(ms)': s.trimmedMeanMs,
  'outliers(z>3)': s.flagged.length,
  'grubbs-G': s.grubbsG,
  'grubbs-crit': s.grubbsCrit,
  suspect: s.grubbsSuspect ? 'yes' : 'no',
});

const benchOutliersCommand: CommandSpec = {
  name: 'bench-outliers',
  summary: 'Z-score (z>3) outlier detection over bench.json pass times with trimmed-mean recompute and a grubbs-lite test.',
  usage: 'ta bench-outliers',
  run: async (_args, ctx: CliContext) => {
    const bench = await readBench(ctx.config.artifactsDir);
    if (!bench?.original || !bench?.ported) {
      ctx.log.error('no bench.json with both sides — run `ta bench` first');
      return 2;
    }
    const original = analyzeSide(bench.original);
    const ported = analyzeSide(bench.ported);
    ctx.log.table([row(original), row(ported)]);
    for (const s of [original, ported]) {
      for (const f of s.flagged) {
        ctx.log.warn(`${s.impl}: pass #${f.pass} flagged (z=${f.z}, ${f.ms}ms vs mean ${s.meanMs}ms)`);
      }
      if (s.grubbsSuspect) {
        ctx.log.warn(`${s.impl}: grubbs-lite G=${s.grubbsG} exceeds crit ${s.grubbsCrit} — most-extreme pass looks like a true outlier`);
      }
      if (s.flagged.length) {
        ctx.log.info(`${s.impl}: trimmed mean ${s.trimmedMeanMs}ms (excluded ${s.flagged.length} pass(es)) vs raw mean ${s.meanMs}ms`);
      }
    }
    const out = {
      generatedAt: nowIso(),
      unit: bench.unit ?? 'mixed',
      rule: 'z > 3',
      original,
      ported,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-outliers.json'), out);
    ctx.log.info(`bench-outliers.json written (${original.flagged.length + ported.flagged.length} total flagged passes)`);
    return 0;
  },
};

const m: Module = {
  id: 'bench-outliers',
  name: 'Bench Outliers',
  category: 'bench',
  description: 'Flags z-score outliers (z>3) in bench pass times, recomputes trimmed means, and applies a grubbs-lite extreme-pass test.',
  keywords: ['bench', 'outlier', 'zscore', 'grubbs', 'trimmed-mean'],
  features: [
    { id: 'bench-outliers:zscore-flag', name: 'Z-score flags', description: 'Passes with |z| > 3 against the side mean/stddev are flagged with their index, time, and z value.', kind: 'detector' },
    { id: 'bench-outliers:trimmed-mean', name: 'Trimmed mean', description: 'Recomputes the per-side mean over non-flagged passes and reports it against the raw mean.', kind: 'utility' },
    { id: 'bench-outliers:grubbs-lite', name: 'Grubbs-lite test', description: 'Single most-extreme standardized deviation compared to a conservative log-adjusted critical value.', kind: 'detector' },
    { id: 'bench-outliers:outlier-count', name: 'Outlier counts', description: 'Per-side flagged-pass counts surfaced in the table output and persisted in bench-outliers.json.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(benchOutliersCommand);
  },
};

export default m;
