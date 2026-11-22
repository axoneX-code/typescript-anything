import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * bench-throughput — converts the per-pass times recorded in bench.json into
 * items/sec throughput for both sides of the port, slices the JIT warmup
 * prefix (config.bench.warmup) off the measurement before averaging, computes
 * run-to-run variance (CV%), and persists a bench-throughput.json summary to
 * the artifacts directory for downstream reports.
 */
type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; samples?: number; original?: Side; ported?: Side };

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((acc, x) => acc + (x - m) * (x - m), 0) / (xs.length - 1));
};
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

type SideStats = { name: string; itemsPerSec: number; steady: number; cvPct: number };

/** items/sec over the steady-state passes: one recorded pass = one item. */
function throughputOf(side: Side, warmup: number): SideStats {
  const steady = side.passMs.slice(Math.min(warmup, side.passMs.length));
  const m = mean(steady);
  const sd = stdev(steady);
  return {
    name: side.name,
    itemsPerSec: m > 0 ? r3(1000 / m) : 0,
    steady: steady.length,
    cvPct: m > 0 ? r3((sd / m) * 100) : 0,
  };
}

const throughputCheck: GateCheck = {
  id: 'bench-throughput',
  name: 'Throughput (items/sec, warmup-excluded)',
  severity: 'warn',
  description: 'Gate check comparing ported items/sec throughput against the original after excluding the JIT warmup prefix of each side.',
  async run(gctx: GateContext): Promise<CheckResult> {
    try {
      const bench = await loadBench(gctx);
      if (!bench?.original || !bench?.ported) {
        return { check: 'bench-throughput', status: 'skip', severity: 'warn', summary: 'no bench.json with passMs arrays for both sides — run `ta bench` first', details: [] };
      }
      const warmup = Math.max(0, Math.floor(gctx.config.bench.warmup));
      const original = throughputOf(bench.original, warmup);
      const ported = throughputOf(bench.ported, warmup);
      if (!ported.steady || !original.steady) {
        return { check: 'bench-throughput', status: 'skip', severity: 'warn', summary: `all passes consumed by warmup (${warmup}) — no steady-state samples left`, details: [] };
      }
      const ratio = original.itemsPerSec > 0 ? ported.itemsPerSec / original.itemsPerSec : 0;
      const noisy = original.cvPct > 10 || ported.cvPct > 10;
      let status: 'pass' | 'warn' | 'fail' = 'pass';
      if (ratio < 0.75) status = 'fail';
      else if (ratio < 0.9 || noisy) status = 'warn';
      const details = [
        `unit '${bench.unit ?? 'mixed'}' — one recorded pass = one item`,
        `warmup: ${warmup} pass(es) excluded per side (config.bench.warmup)`,
        `original ${original.name}: ${original.itemsPerSec} items/sec over ${original.steady} steady pass(es), CV ${original.cvPct}%`,
        `ported ${ported.name}: ${ported.itemsPerSec} items/sec over ${ported.steady} steady pass(es), CV ${ported.cvPct}%`,
        `throughput ratio ported/original: ${r3(ratio)}x — the port is ${ratio >= 1 ? 'faster' : 'slower'} than the original`,
        `variance: ${noisy ? 'noisy run (CV > 10%) — raise --samples or control GC before trusting the ratio' : 'stable (CV <= 10% on both sides)'}`,
      ];
      try {
        const outPath = path.join(gctx.config.artifactsDir, 'bench-throughput.json');
        await fsp.mkdir(gctx.config.artifactsDir, { recursive: true });
        await fsp.writeFile(outPath, JSON.stringify({
          generatedAt: new Date().toISOString(),
          unit: bench.unit ?? 'mixed',
          warmupExcluded: warmup,
          original,
          ported,
          ratio: r3(ratio),
        }, null, 2) + '\n', 'utf8');
        details.push(`report: ${outPath}`);
      } catch (err) {
        details.push(`report write skipped: ${String(err)}`);
      }
      const verdict = status === 'fail' ? 'FAIL — throughput collapsed below 0.75x' : status === 'warn' ? 'WARN — borderline ratio or noisy samples' : 'PASS — within throughput budget';
      return {
        check: 'bench-throughput',
        status,
        severity: 'warn',
        summary: `items/sec (warmup excluded): ported ${ported.itemsPerSec} vs original ${original.itemsPerSec} — ${verdict}`,
        details,
      };
    } catch (err) {
      return { check: 'bench-throughput', status: 'skip', severity: 'warn', summary: `throughput check skipped: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'bench-throughput',
  name: 'Throughput',
  category: 'bench',
  description: 'Turns recorded per-pass times into warmup-excluded items/sec throughput for both sides of the port, flags throughput collapse and noisy variance, and persists a bench-throughput.json summary.',
  keywords: ['bench', 'throughput', 'items', 'warmup', 'variance'],
  features: [
    { id: 'bench-throughput:items', name: 'Items per second', description: 'Computes items/sec as 1000 / steady-state mean pass time per side; one recorded pass counts as one item.', kind: 'check' },
    { id: 'bench-throughput:warmup', name: 'Warmup exclusion', description: 'Slices the first config.bench.warmup passes off each side before averaging, so JIT warmup cannot masquerade as throughput.', kind: 'utility' },
    { id: 'bench-throughput:variance', name: 'Variance guard', description: 'Coefficient of variation is computed per side; CV > 10% downgrades the check to warn and tells the user to raise samples or control GC.', kind: 'detector' },
    { id: 'bench-throughput:report', name: 'Report artifact', description: 'Writes .ta/bench-throughput.json with per-side items/sec, steady sample counts, CV, warmup exclusion, and the ported/original ratio.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerCheck(throughputCheck);
  },
};

export default m;
