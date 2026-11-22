import { getHeapStatistics } from 'node:v8';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * profile-allocation-tracker — an in-process gate check emitting gc-guarded
 * allocation signals: it waits for a quiet heap (the GC guard), then probes
 * object-churn growth, string-concat allocation per concat, and retention of
 * dropped references, reporting every number it measured.
 */

const GUARD_EPS = 32 * 1024; // quiet when consecutive drift < 32KB
const r2 = (v: number): number => Math.round(v * 100) / 100;
const kb = (v: number): number => r2(v / 1024);

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function used(): number {
  return getHeapStatistics().used_heap_size;
}

/** gc guard: sample used heap until consecutive drift stays under GUARD_EPS. */
async function gcGuard(): Promise<{ quiet: boolean; rounds: number; lastDriftBytes: number }> {
  let last = used();
  const drifts: number[] = [];
  for (let i = 0; i < 24; i++) {
    await sleep(5);
    const now = used();
    drifts.push(Math.abs(now - last));
    last = now;
  }
  const last3 = drifts.slice(-3);
  return { quiet: last3.every((d) => d < GUARD_EPS), rounds: drifts.length, lastDriftBytes: last3[last3.length - 1] ?? 0 };
}

/** growth signal: object churn across batches (refs dropped per batch). */
async function growthProbe(): Promise<{ ops: number; bytesPerOp: number; deltaBytes: number }> {
  const before = used();
  const BATCHES = 20;
  const BATCH = 750;
  for (let b = 0; b < BATCHES; b++) {
    const arr: Array<{ a: number; b: number; c: string }> = [];
    for (let i = 0; i < BATCH; i++) arr.push({ a: i, b: i * 2, c: 'x' });
  }
  const delta = Math.max(0, used() - before);
  return { ops: BATCHES * BATCH, bytesPerOp: delta / (BATCHES * BATCH), deltaBytes: delta };
}

/** concat signal: counted string concats and their retained byte growth. */
async function concatProbe(count: number): Promise<{ count: number; bytesPerConcat: number; deltaBytes: number }> {
  const before = used();
  let s = 'seed';
  for (let i = 0; i < count; i++) s += 'x';
  const delta = Math.max(0, used() - before);
  return { count, bytesPerConcat: delta / Math.max(count, 1), deltaBytes: delta };
}

/** retention signal: bytes held while referenced vs after dropping the refs. */
async function retentionProbe(): Promise<{ retainedBytes: number; afterReleaseBytes: number }> {
  const before = used();
  let keep: Array<{ x: number; y: number }> | null = [];
  for (let i = 0; i < 2000; i++) keep.push({ x: i, y: i });
  const held = Math.max(0, used() - before);
  keep = null;
  await sleep(50); // release window without forced GC — GC-lag aware
  const after = Math.max(0, used() - before);
  return { retainedBytes: held, afterReleaseBytes: after };
}

const m: Module = {
  id: 'profile-allocation-tracker',
  name: 'Allocation Tracker',
  category: 'profile',
  description: 'Gate check emitting gc-guarded allocation signals: quiet-heap guard, object-churn growth per op, bytes per string concat, and retention of dropped references, all measured in-process via v8 heap statistics.',
  keywords: ['allocation', 'heap', 'gc', 'memory', 'profile'],
  features: [
    { id: 'profile-allocation-tracker:gc-guard', name: 'GC guard', description: 'Samples used_heap_size every 5ms (up to 24 rounds) and only trusts measurements when the last three drifts stay under 32KB; noisy heaps are warned, not silently measured.', kind: 'check' },
    { id: 'profile-allocation-tracker:growth', name: 'Growth probe', description: 'Churns 15,000 small objects across 20 batched allocations (refs dropped per batch) and reports measured bytes per object plus the total delta.', kind: 'check' },
    { id: 'profile-allocation-tracker:concat-count', name: 'Concat count', description: 'Performs a counted 4,000-step string concat probe and reports bytes per concat; a threshold (allocBytesPerConcatWarn, default 128) turns over-allocation into a warn.', kind: 'check' },
    { id: 'profile-allocation-tracker:retention', name: 'Retention signal', description: 'Holds 2,000 objects while referenced, drops the only reference, waits a 50ms release window (no forced GC), and reports how many bytes remained attributed.', kind: 'check' },
  ],
  register(ctx) {
    const allocCheck: GateCheck = {
      id: 'profile-allocation-tracker:signals',
      name: 'GC-guarded allocation signals',
      severity: 'warn',
      description: 'Measures allocation growth, string-concat cost, and retention behind a quiet-heap guard and reports the raw numbers.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'profile-allocation-tracker:signals';
        try {
          const guard = await gcGuard();
          const growth = await growthProbe();
          const concat = await concatProbe(4000);
          const retention = await retentionProbe();
          const warnRaw: unknown = gctx.config.raw.allocBytesPerConcatWarn;
          const warnPer = typeof warnRaw === 'number' && warnRaw > 0 ? warnRaw : 128;
          const details: string[] = [
            `gc guard: ${guard.quiet ? 'quiet' : 'NOISY'} after ${guard.rounds} rounds — last drift ${kb(guard.lastDriftBytes)}KB (guard epsilon ${kb(GUARD_EPS)}KB)`,
            `growth: ${growth.ops} object allocations churned — ${r2(growth.bytesPerOp)} bytes/op, total delta ${kb(growth.deltaBytes)}KB`,
            `concat count: ${concat.count} concats — ${r2(concat.bytesPerConcat)} bytes/concat (retained ${kb(concat.deltaBytes)}KB)`,
            `retention: ${kb(retention.retainedBytes)}KB held while referenced; ${kb(retention.afterReleaseBytes)}KB still attributed after the 50ms release window (GC lag possible)`,
          ];
          if (!guard.quiet) {
            return res(id, 'warn', 'warn', 'heap never went quiet — allocation numbers above carry GC in-flight error (gc guard tripped)', details);
          }
          if (concat.bytesPerConcat > warnPer) {
            return res(id, 'warn', 'warn', `string concat allocates ${r2(concat.bytesPerConcat)} bytes/concat > ${warnPer} warn threshold (concat count probe)`, details);
          }
          return res(id, 'pass', 'warn', `allocation signals clean — ${r2(growth.bytesPerOp)} B/op objects, ${r2(concat.bytesPerConcat)} B/concat behind a quiet gc guard`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(allocCheck);
  },
};

export default m;
