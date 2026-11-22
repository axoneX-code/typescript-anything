import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * bench-memory-ceiling — RSS ceiling guard for the current process: samples
 * process.memoryUsage().rss over a short window, fits a least-squares slope
 * (the leak trend), compares the measured RSS against a configurable ceiling
 * (raw.bench.memoryCeilingMb, default 512MB), cross-checks the ported
 * heapDelta recorded in bench.json, and persists every sample plus the
 * verdict to bench-memory-ceiling.json.
 */
const SAMPLE_COUNT = 10;
const SAMPLE_INTERVAL_MS = 50;
const DEFAULT_CEILING_MB = 512;
const LEAK_KB_PER_SEC = 256;

const r3 = (v: number): number => Math.round(v * 1000) / 1000;
const sleep = (ms: number): Promise<void> => new Promise((res) => { setTimeout(res, ms); });

/** Ceiling in bytes from raw config (raw.bench.memoryCeilingMb or raw.memoryCeilingMb); 512MB default. */
function ceilingBytes(raw: Record<string, unknown>): number {
  const bench = raw.bench;
  const val = typeof bench === 'object' && bench !== null
    ? (bench as Record<string, unknown>).memoryCeilingMb
    : raw.memoryCeilingMb;
  return typeof val === 'number' && Number.isFinite(val) && val > 0
    ? Math.round(val * 1024 * 1024)
    : DEFAULT_CEILING_MB * 1024 * 1024;
}

/** Least-squares slope of y over x; 0 when x does not vary. */
function slope(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]!; my += ys[i]!; }
  mx /= n;
  my /= n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) * (xs[i]! - mx);
  }
  return den === 0 ? 0 : num / den;
}

const rssCeilingCheck: GateCheck = {
  id: 'bench-memory-ceiling',
  name: 'Memory ceiling (RSS guard + leak slope)',
  severity: 'error',
  description: 'Fails when process RSS crosses the configured ceiling or when a sustained positive RSS slope over the sample window exceeds the leak threshold.',
  async run(gctx: GateContext): Promise<CheckResult> {
    try {
      const limit = ceilingBytes(gctx.config.raw);
      const samples: Array<{ tMs: number; rssBytes: number }> = [];
      const t0 = performance.now();
      for (let i = 0; i < SAMPLE_COUNT; i++) {
        samples.push({ tMs: r3(performance.now() - t0), rssBytes: process.memoryUsage().rss });
        if (i < SAMPLE_COUNT - 1) await sleep(SAMPLE_INTERVAL_MS);
      }
      const windowMs = samples[samples.length - 1]?.tMs ?? 0;
      const rssNow = samples[samples.length - 1]?.rssBytes ?? 0;
      const slopeBPerMs = slope(samples.map((s) => s.tMs), samples.map((s) => s.rssBytes));
      const leakKbPerSec = r3((slopeBPerMs * 1000) / 1024);
      const overCeiling = rssNow > limit;
      const leaking = leakKbPerSec > LEAK_KB_PER_SEC;
      // Cross-check the ported heapDelta recorded by `ta bench`, when present.
      const benchRec = gctx.artifacts.bench as Record<string, unknown> | null | undefined;
      const portedSide = typeof benchRec === 'object' && benchRec !== null
        ? (benchRec.ported as { heapDelta?: unknown } | null | undefined)
        : undefined;
      const heapDelta = typeof portedSide?.heapDelta === 'number' && Number.isFinite(portedSide.heapDelta)
        ? portedSide.heapDelta
        : null;
      const details = [
        `rss: current ${Math.round(rssNow / 1024)}KB over a ${Math.round(windowMs)}ms window (${SAMPLE_COUNT} samples, ${SAMPLE_INTERVAL_MS}ms apart)`,
        `ceiling: ${Math.round(limit / (1024 * 1024))}MB (raw.bench.memoryCeilingMb override, ${DEFAULT_CEILING_MB}MB default) — ${overCeiling ? 'EXCEEDED' : 'not exceeded'}`,
        `leak slope: ${leakKbPerSec}KB/sec (least-squares fit over the samples; threshold ${LEAK_KB_PER_SEC}KB/sec) — ${leaking ? 'sustained growth flagged' : 'flat within threshold'}`,
      ];
      if (heapDelta !== null) details.push(`bench.json ported heapDelta: ${Math.round(heapDelta / 1024)}KB retained across the bench run (informational; ceiling applies to live RSS)`);
      details.push('heuristic note: the slope window is short — a positive slope here prompts a longer re-measurement, it is not a leak verdict by itself');
      try {
        const outPath = path.join(gctx.config.artifactsDir, 'bench-memory-ceiling.json');
        await fsp.mkdir(gctx.config.artifactsDir, { recursive: true });
        await fsp.writeFile(outPath, JSON.stringify({
          generatedAt: new Date().toISOString(),
          ceilingBytes: limit,
          rssBytes: Math.round(rssNow),
          leakKbPerSec,
          portedHeapDelta: heapDelta,
          samples,
        }, null, 2) + '\n', 'utf8');
        details.push(`report: ${outPath}`);
      } catch (err) {
        details.push(`report write skipped: ${String(err)}`);
      }
      const status: 'pass' | 'fail' = overCeiling || leaking ? 'fail' : 'pass';
      return {
        check: 'bench-memory-ceiling',
        status,
        severity: 'error',
        summary: `rss ${Math.round(rssNow / (1024 * 1024))}MB vs ceiling ${Math.round(limit / (1024 * 1024))}MB, slope ${leakKbPerSec}KB/sec — ${status === 'fail' ? 'ceiling/leak guard tripped' : 'within budget'}`,
        details,
      };
    } catch (err) {
      return { check: 'bench-memory-ceiling', status: 'skip', severity: 'error', summary: `memory ceiling check skipped: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'bench-memory-ceiling',
  name: 'Memory Ceiling',
  category: 'bench',
  description: 'Guard check sampling live RSS against a configurable memory ceiling with a least-squares leak-slope fit, cross-checking the ported heapDelta from bench.json and persisting bench-memory-ceiling.json.',
  keywords: ['bench', 'memory', 'rss', 'ceiling', 'leak', 'slope'],
  features: [
    { id: 'bench-memory-ceiling:rss', name: 'RSS sampling', description: `Samples process.memoryUsage().rss ${SAMPLE_COUNT} times across the check window; the last sample is the live figure judged against the ceiling.`, kind: 'check' },
    { id: 'bench-memory-ceiling:ceiling', name: 'Ceiling policy', description: 'Ceiling bytes resolve from raw.bench.memoryCeilingMb (fallback raw.memoryCeilingMb) with a 512MB default; RSS above it fails the check at error severity.', kind: 'policy' },
    { id: 'bench-memory-ceiling:leak-slope', name: 'Leak slope', description: `Least-squares slope over the RSS samples; sustained growth beyond ${LEAK_KB_PER_SEC}KB/sec trips the leak flag, with an explicit short-window caveat.`, kind: 'detector' },
    { id: 'bench-memory-ceiling:report', name: 'Report artifact', description: 'Persists every RSS sample, the ceiling, the slope, and the ported heapDelta cross-check to .ta/bench-memory-ceiling.json.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerCheck(rssCeilingCheck);
  },
};

export default m;
