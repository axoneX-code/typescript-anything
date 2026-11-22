import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * bench-tail-latency — gate check over the deep tail of the recorded pass
 * times: p99 and p999 per side (linear-interpolated quantiles), the robust
 * MAD spread, and a spike flag counting passes beyond the 3x-IQR extreme
 * fence. The port fails the check when its p999 exceeds 2x the original or
 * when spikes eat more than 5% of its samples.
 */
type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; samples?: number; original?: Side; ported?: Side };

const median = (xs: number[]): number => quantile(xs, 0.5);

/** Linear-interpolated quantile of an unsorted sample set. */
function quantile(xs: number[], q: number): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}

/** Median absolute deviation — a robust spread estimate immune to the spikes it is measuring. */
function mad(xs: number[]): number {
  if (!xs.length) return 0;
  const m = median(xs);
  return median(xs.map((x) => Math.abs(x - m)));
}

const r3 = (v: number): number => Math.round(v * 1000) / 1000;

function toSide(v: unknown): Side | null {
  const s = v as { name?: unknown; passMs?: unknown } | null | undefined;
  if (!s || typeof s !== 'object') return null;
  const passMs = Array.isArray(s.passMs)
    ? (s.passMs as unknown[]).filter((p): p is number => typeof p === 'number' && Number.isFinite(p))
    : [];
  if (!passMs.length) return null;
  return { name: typeof s.name === 'string' ? s.name : '?', passMs };
}

function toBench(v: unknown): BenchFile | null {
  const rec = v as Record<string, unknown> | null | undefined;
  if (!rec || typeof rec !== 'object') return null;
  const original = toSide(rec.original);
  const ported = toSide(rec.ported);
  if (!original || !ported) return null;
  const bench: BenchFile = { original, ported };
  if (typeof rec.unit === 'string') bench.unit = rec.unit;
  if (typeof rec.samples === 'number') bench.samples = rec.samples;
  return bench;
}

async function loadBench(gctx: GateContext): Promise<BenchFile | null> {
  const direct = toBench(gctx.artifacts.bench);
  if (direct) return direct;
  try {
    const text = await fsp.readFile(path.join(gctx.config.artifactsDir, 'bench.json'), 'utf8');
    return toBench(JSON.parse(text));
  } catch {
    return null;
  }
}

type TailStats = {
  name: string; n: number; p99Ms: number; p999Ms: number; madMs: number; spikes: number; spikeRate: number;
};

function tailOf(side: Side): TailStats {
  const xs = side.passMs;
  const q1 = quantile(xs, 0.25);
  const q3 = quantile(xs, 0.75);
  const extremeFence = q3 + 3 * (q3 - q1);
  const spikes = xs.filter((v) => v > extremeFence).length;
  return {
    name: side.name,
    n: xs.length,
    p99Ms: r3(quantile(xs, 0.99)),
    p999Ms: r3(quantile(xs, 0.999)),
    madMs: r3(mad(xs)),
    spikes,
    spikeRate: xs.length ? r3((spikes / xs.length) * 100) : 0,
  };
}

const P999_FACTOR = 2;
const SPIKE_RATE_PCT = 5;

const tailCheck: GateCheck = {
  id: 'bench-tail-latency',
  name: 'Tail latency (p99/p999 + spike guard)',
  severity: 'warn',
  description: 'Gate check failing when the ported p999 exceeds 2x the original p999, or when extreme-fence spikes exceed 5% of the ported samples.',
  async run(gctx: GateContext): Promise<CheckResult> {
    try {
      const bench = await loadBench(gctx);
      if (!bench?.original || !bench?.ported) {
        return { check: 'bench-tail-latency', status: 'skip', severity: 'warn', summary: 'no bench.json with passMs arrays for both sides — run `ta bench` first', details: [] };
      }
      const original = tailOf(bench.original);
      const ported = tailOf(bench.ported);
      const p999Ratio = original.p999Ms > 0 ? ported.p999Ms / original.p999Ms : ported.p999Ms > 0 ? Infinity : 1;
      const overP999 = p999Ratio > P999_FACTOR;
      const overSpikes = ported.spikeRate > SPIKE_RATE_PCT;
      const status: 'pass' | 'warn' | 'fail' = overP999 || overSpikes ? 'fail' : 'pass';
      const details = [
        `unit '${bench.unit ?? 'mixed'}' — ${original.n} original / ${ported.n} ported sample(s)`,
        `p99: original ${original.p99Ms}ms vs ported ${ported.p99Ms}ms (delta ${r3(ported.p99Ms - original.p99Ms)}ms)`,
        `p999: original ${original.p999Ms}ms vs ported ${ported.p999Ms}ms — limit ${P999_FACTOR}x original = ${r3(P999_FACTOR * original.p999Ms)}ms`,
        `mad: original ${original.madMs}ms, ported ${ported.madMs}ms (robust spread; compare against p99 to judge skew)`,
        `spikes: original ${original.spikes}/${original.n} (${original.spikeRate}%), ported ${ported.spikes}/${ported.n} (${ported.spikeRate}%) beyond the 3x-IQR extreme fence`,
      ];
      if (overP999) details.push(`p999 breach: ported tail is ${r3(p999Ratio)}x the original — investigate one-off stalls (GC, JIT deopt, lock contention) in the port`);
      if (overSpikes) details.push(`spike breach: ${ported.spikeRate}% of ported passes sit beyond the extreme fence (limit ${SPIKE_RATE_PCT}%)`);
      return {
        check: 'bench-tail-latency',
        status,
        severity: 'warn',
        summary: `p99 ${ported.p99Ms}ms / p999 ${ported.p999Ms}ms ported vs p99 ${original.p99Ms}ms / p999 ${original.p999Ms}ms original — ${status === 'fail' ? 'tail budget breached' : 'within tail budget'}`,
        details,
      };
    } catch (err) {
      return { check: 'bench-tail-latency', status: 'skip', severity: 'warn', summary: `tail latency check skipped: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'bench-tail-latency',
  name: 'Tail Latency',
  category: 'bench',
  description: 'Gate check over the deep tail of bench pass times: p99 and p999 quantiles per side, MAD spread, and extreme-fence spike flags with a 2x p999 budget against the original.',
  keywords: ['bench', 'latency', 'tail', 'p99', 'p999', 'mad', 'spike'],
  features: [
    { id: 'bench-tail-latency:p99', name: 'p99 tail', description: 'Linear-interpolated 99th percentile of per-pass times computed for both the original and the ported side.', kind: 'check' },
    { id: 'bench-tail-latency:p999', name: 'p999 tail', description: 'The 99.9th percentile per side; the check fails when the ported p999 exceeds 2x the original p999.', kind: 'check' },
    { id: 'bench-tail-latency:mad', name: 'MAD spread', description: 'Median absolute deviation per side — a robust spread measure that the reported spikes cannot inflate.', kind: 'utility' },
    { id: 'bench-tail-latency:spike-flag', name: 'Spike flag', description: 'Passes beyond the 3x-IQR extreme fence are counted per side; a ported spike rate above 5% fails the check.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerCheck(tailCheck);
  },
};

export default m;
