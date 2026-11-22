import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * profile-event-loop-lag — an in-process gate check metering event-loop lag:
 * it schedules 1ms timers and measures how late they fire (drift = lag),
 * aggregates p50/p95/p99 over the measurement window plus a worst rolling
 * bucket, and times a setImmediate chain as the macrotask drain rate.
 */

const r2 = (v: number): number => Math.round(v * 100) / 100;

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function knob(raw: Record<string, unknown>, name: string, fallback: number, min: number, max: number): number {
  const v: unknown = raw[name];
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : fallback;
}

/** Linear-interpolated quantile of an unsorted sample set. */
function quantile(xs: number[], q: number): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return (s[lo] ?? 0) + ((s[hi] ?? 0) - (s[lo] ?? 0)) * (pos - lo);
}

const nowMs = (): number => Number(process.hrtime.bigint()) / 1e6;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/** Drift meter: schedule 1ms ticks; lag = actual fire time minus schedule. */
async function meter(windowMs: number): Promise<{ samples: number[]; worstBucketMs: number }> {
  const samples: number[] = [];
  const buckets: number[] = [];
  const start = nowMs();
  while (nowMs() - start < windowMs) {
    const t0 = process.hrtime.bigint();
    await sleep(1);
    const lagMs = Math.max(0, Number(process.hrtime.bigint() - t0) / 1e6 - 1);
    samples.push(lagMs);
    if (samples.length % 10 === 0) buckets.push(Math.max(...samples.slice(-10)));
  }
  return { samples, worstBucketMs: buckets.length > 0 ? Math.max(...buckets) : 0 };
}

/** Drain rate: per-op time of a setImmediate macrotask chain. */
async function drain(hops: number): Promise<number> {
  const t0 = process.hrtime.bigint();
  for (let i = 0; i < hops; i++) await new Promise((r) => setImmediate(r));
  return (Number(process.hrtime.bigint() - t0) / 1000) / hops; // µs per hop
}

const m: Module = {
  id: 'profile-event-loop-lag',
  name: 'Event Loop Lag',
  category: 'profile',
  description: 'Gate check metering event-loop lag with percentiles: 1ms timer drift samples over a bounded window, worst rolling bucket, and a setImmediate drain rate, with a configurable p95 threshold.',
  keywords: ['event-loop', 'lag', 'p95', 'percentiles', 'latency'],
  features: [
    { id: 'profile-event-loop-lag:meter', name: 'Drift meter', description: 'Schedules 1ms timers and records each tick fire-time drift (actual minus scheduled) as a lag sample; negative drift clamps to zero.', kind: 'check' },
    { id: 'profile-event-loop-lag:p95', name: 'p95 verdict', description: 'Computes p50/p95/p99 lag by linear-interpolated quantiles; the check warns when p95 exceeds eventLoopLagP95Ms (default 10ms).', kind: 'check' },
    { id: 'profile-event-loop-lag:window', name: 'Bounded window', description: 'Measurement runs inside a bounded window (eventLoopLagWindowMs, default 250ms, clamped 100–2000ms) and reports the worst rolling 10-sample bucket inside it.', kind: 'check' },
    { id: 'profile-event-loop-lag:drain', name: 'Drain rate', description: 'Times a 300-hop setImmediate chain and reports microseconds per hop — the macrotask queue drain speed under current load.', kind: 'check' },
  ],
  register(ctx) {
    const lagCheck: GateCheck = {
      id: 'profile-event-loop-lag:measure',
      name: 'Event-loop lag audit',
      severity: 'warn',
      description: 'p95 event-loop lag over the configured window must stay under the configured threshold.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'profile-event-loop-lag:measure';
        try {
          const windowMs = knob(gctx.config.raw, 'eventLoopLagWindowMs', 250, 100, 2000);
          const p95MaxMs = knob(gctx.config.raw, 'eventLoopLagP95Ms', 10, 0.5, 5000);
          const { samples, worstBucketMs } = await meter(windowMs);
          const drainUs = await drain(300);
          if (samples.length < 5) {
            return res(id, 'skip', 'warn', 'too few drift samples collected — the window closed before the meter warmed up', []);
          }
          const p50 = quantile(samples, 0.5);
          const p95 = quantile(samples, 0.95);
          const p99 = quantile(samples, 0.99);
          const details: string[] = [
            `meter: ${samples.length} drift samples over ${r2(windowMs)}ms window (1ms scheduled tick) — p50 ${r2(p50)}ms, p95 ${r2(p95)}ms, p99 ${r2(p99)}ms`,
            `window: worst rolling 10-sample bucket lag ${r2(worstBucketMs)}ms`,
            `drain: 300 setImmediate hops — ${r2(drainUs)}µs per hop (macrotask queue drain rate)`,
          ];
          if (p95 <= p95MaxMs) {
            return res(id, 'pass', 'warn', `event-loop lag p95 ${r2(p95)}ms <= ${r2(p95MaxMs)}ms threshold across ${samples.length} samples`, details);
          }
          return res(id, 'warn', 'warn', `event-loop lag p95 ${r2(p95)}ms > ${r2(p95MaxMs)}ms threshold — the loop stalls long enough to miss 1ms deadlines`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(lagCheck);
  },
};

export default m;
