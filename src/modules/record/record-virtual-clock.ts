import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Corpus, Module, ModuleContext, Rng } from '../../types.js';

/**
 * Virtual clock: now() applies the TA_EPOCH offset (milliseconds) whenever the
 * environment variable is set; otherwise it is plain Date.now().
 */
export function now(): number {
  const raw = process.env['TA_EPOCH'];
  if (!raw) return Date.now();
  const offset = Number(raw);
  return Number.isFinite(offset) ? Date.now() + offset : Date.now();
}

interface MonotonicState {
  last: number;
  violations: number;
  samples: number;
}

/** Install the virtual-clock guards: baseline capture, monotonic sampling, fake-now drift audit. */
export function install(ctx: ModuleContext): void {
  ctx.on('record:before', () => {
    ctx.store.set('record-virtual-clock:baseline', { wall: Date.now(), perf: performance.now(), viaNow: now() });
    ctx.store.set('record-virtual-clock:monotonic', { last: Date.now(), violations: 0, samples: 0 } satisfies MonotonicState);
  });

  ctx.on('record:case', () => {
    const mono = ctx.store.get<MonotonicState>('record-virtual-clock:monotonic');
    if (!mono) return;
    const t = Date.now();
    mono.samples++;
    if (t < mono.last) mono.violations++; // a patched Date.now can run backwards
    mono.last = t;
  });

  ctx.on('record:after', async () => {
    try {
      const base = ctx.store.get<{ wall: number; perf: number; viaNow: number }>('record-virtual-clock:baseline');
      const mono = ctx.store.get<MonotonicState>('record-virtual-clock:monotonic');
      if (!base || !mono) return;
      const wallDelta = Date.now() - base.wall;
      const perfDelta = performance.now() - base.perf;
      const drift = Math.abs(wallDelta - perfDelta);
      const verdict =
        mono.violations > 0 ? 'non-monotonic' : drift > 2000 ? 'suspected-fake-clock' : 'ok';
      const audit = {
        generatedAt: new Date().toISOString(),
        epochOffsetMs: now() - Date.now(),
        virtualNowAtStart: base.viaNow,
        wallDeltaMs: Math.round(wallDelta),
        perfDeltaMs: Math.round(perfDelta),
        clockDriftMs: Math.round(drift),
        monotonicSamples: mono.samples,
        monotonicViolations: mono.violations,
        verdict,
      };
      const file = path.join(ctx.config.artifactsDir, 'clock-audit.json');
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, JSON.stringify(audit, null, 2) + '\n', 'utf8');
      if (verdict !== 'ok') {
        ctx.log.warn(
          `record-virtual-clock: ${verdict} (drift ${audit.clockDriftMs}ms, ${mono.violations} non-monotonic samples)`,
        );
      }
    } catch (err) {
      ctx.log.warn(`record-virtual-clock: audit failed: ${String(err)}`);
    }
  });
}

/** Date boundary values: epoch edges, Y2038, leap days, DST transitions, year 9999, ±8.64e15. */
const BOUNDARIES: ReadonlyArray<{ label: string; ms: number }> = [
  { label: 'epoch-1970', ms: 0 },
  { label: 'pre-epoch', ms: -1 },
  { label: 'y2038-seconds', ms: Date.UTC(2038, 0, 19, 3, 14, 7) },
  { label: 'y2038-plus-1s', ms: Date.UTC(2038, 0, 19, 3, 14, 8) },
  { label: 'leap-day-2000', ms: Date.UTC(2000, 1, 29, 12, 0, 0) },
  { label: 'dst-us-spring-2024', ms: Date.UTC(2024, 2, 10, 7, 0, 0) },
  { label: 'dst-us-fall-2024', ms: Date.UTC(2024, 10, 3, 6, 0, 0) },
  { label: 'dst-eu-spring-2023', ms: Date.UTC(2023, 2, 26, 1, 0, 0) },
  { label: 'dst-eu-fall-2023', ms: Date.UTC(2023, 9, 29, 1, 0, 0) },
  { label: 'year-9999-edge', ms: Date.UTC(9999, 11, 31, 23, 59, 59, 999) },
  { label: 'max-ecmascript-date', ms: 8.64e15 },
  { label: 'min-ecmascript-date', ms: -8.64e15 },
];

const MIN_DATE_MS = -8.64e15;
const MAX_DATE_MS = 8.64e15;

const m: Module = {
  id: 'record-virtual-clock',
  name: 'Virtual Clock',
  category: 'record',
  description: 'Virtual-clock utilities and guards: TA_EPOCH-offset now(), Date.now monotonic/drift audits around recording, and a corpus of Date boundary values.',
  keywords: ['clock', 'date', 'epoch', 'dst', 'monotonic', '2038'],
  features: [
    { id: 'record-virtual-clock:epoch-offset', name: 'Epoch offset', description: 'now() adds the TA_EPOCH millisecond offset when set, giving recordings a movable virtual wall clock without patching Date.', kind: 'utility' },
    { id: 'record-virtual-clock:boundary-dates', name: 'Boundary dates', description: 'Corpus walking Date edges — 1970/-1ms, Y2038 second boundaries, leap day, US/EU DST transitions, year 9999 and the ±8.64e15 ECMAScript limits.', kind: 'corpus' },
    { id: 'record-virtual-clock:monotonic-audit', name: 'Monotonic audit', description: 'Samples Date.now at every record:case event and flags any backwards step in .ta/clock-audit.json.', kind: 'hook' },
    { id: 'record-virtual-clock:fake-now-guard', name: 'Fake-now guard', description: 'Compares wall-clock delta against performance.now delta over the recording run; a drift beyond 2s is reported as a suspected monkey-patched/frozen clock.', kind: 'detector' },
  ],
  register(ctx) {
    install(ctx);
    let cell = 0;
    const corpus: Corpus = {
      id: 'record-virtual-clock',
      name: 'Date Boundary Corpus',
      category: 'record',
      description: 'Deterministic walk over Date boundary values (see module record-virtual-clock).',
      generate(rng: Rng): unknown {
        const n = cell++ & 0x7fffffff;
        const base = BOUNDARIES[n % BOUNDARIES.length]!;
        const jitter = rng.bool() ? (rng.bool() ? 1 : -1) : 0;
        const ms = Math.max(MIN_DATE_MS, Math.min(MAX_DATE_MS, base.ms + jitter));
        return new Date(ms);
      },
    };
    ctx.registerCorpus(corpus);
  },
};

export default m;
