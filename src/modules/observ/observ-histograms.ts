import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * observ-histograms — fixed-bucket histogram math over pipeline phase
 * durations. Phase-end events are observed into fixed upper bounds
 * [1,2,5,10,20,50,100,200,500,1000,+Inf]; snapshots carry counts/sum/min/max/
 * mean; the current snapshot is merged with the persisted previous-run
 * snapshot in .ta/histograms.json so history accumulates across runs; and
 * the report renders each bucket as an ASCII bar.
 */

interface Hist {
  bounds: number[];
  counts: number[];
  sum: number;
  count: number;
  min: number;
  max: number;
}

interface Snapshot extends Hist {
  mean: number;
}

const BOUNDS: readonly number[] = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, Infinity];

function bucketOf(v: number): number {
  for (let i = 0; i < BOUNDS.length; i++) if (v <= BOUNDS[i]) return i;
  return BOUNDS.length - 1;
}

function newHist(): Hist {
  return { bounds: [...BOUNDS], counts: new Array<number>(BOUNDS.length).fill(0), sum: 0, count: 0, min: Infinity, max: -Infinity };
}

function observe(h: Hist, v: number): void {
  h.counts[bucketOf(v)] += 1;
  h.sum += v;
  h.count += 1;
  h.min = Math.min(h.min, v);
  h.max = Math.max(h.max, v);
}

function snapshot(h: Hist): Snapshot {
  return { ...h, mean: h.count > 0 ? h.sum / h.count : 0 };
}

/** Merge two snapshots elementwise; mismatched bounds keep the live counts only. */
function merge(live: Snapshot, prev: Snapshot): Snapshot {
  if (prev.bounds.length === live.bounds.length && prev.bounds.every((b, i) => b === live.bounds[i])) {
    const counts = live.counts.map((c, i) => c + (prev.counts[i] ?? 0));
    return {
      bounds: live.bounds, counts,
      sum: live.sum + prev.sum, count: live.count + prev.count,
      min: Math.min(live.min, prev.min), max: Math.max(live.max, prev.max),
      mean: live.count + prev.count > 0 ? (live.sum + prev.sum) / (live.count + prev.count) : 0,
    };
  }
  return live; // incompatible persisted bucket layout — keep the live snapshot
}

function numField(payload: unknown, keys: readonly string[]): number | null {
  if (payload === null || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const k of keys) {
    const v = p[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

const PHASE_ENDS: readonly (readonly [EventName, string])[] = [
  ['record:after', 'record'], ['replay:after', 'replay'], ['diff:after', 'diff'],
  ['gate:after', 'gate'], ['bench:after', 'bench'], ['fuzz:after', 'fuzz'],
  ['port:after', 'port'], ['report:after', 'report'],
];

const BAR_MAX = 24;

function renderHist(name: string, s: Snapshot): string[] {
  const out = [`**${name}** — n=${s.count}, mean=${s.mean.toFixed(1)}, min=${s.min === Infinity ? 0 : s.min}, max=${s.max === -Infinity ? 0 : s.max}`, ''];
  const peak = Math.max(...s.counts, 1);
  for (let i = 0; i < s.counts.length; i++) {
    const c = s.counts[i];
    const bound = s.bounds[i] === Infinity ? '+Inf' : `<=${s.bounds[i]}`;
    const bar = '#'.repeat(Math.round((c / peak) * BAR_MAX));
    const pct = s.count > 0 ? ((c / s.count) * 100).toFixed(1) : '0.0';
    out.push(`    ${bound.padEnd(7)} | ${bar.padEnd(BAR_MAX)} ${String(c).padStart(4)} (${pct}%)`);
  }
  out.push('');
  return out;
}

const m: Module = {
  id: 'observ-histograms',
  name: 'Histograms',
  category: 'observ',
  description: 'Observes pipeline phase durations into fixed-bucket histograms, merges snapshots across runs into .ta/histograms.json, and renders every bucket as an ASCII bar with counts and percentages.',
  keywords: ['histogram', 'buckets', 'statistics', 'durations', 'observability'],
  features: [
    { id: 'observ-histograms:observe', name: 'Observe durations', description: 'Every phase-end event (record/replay/diff/gate/bench/fuzz/port/report :after) with a durationMs/duration/elapsedMs payload is observed into phase.<name>.ms.', kind: 'hook' },
    { id: 'observ-histograms:snapshot', name: 'Snapshot', description: 'snapshot() freezes a histogram into counts per fixed bound plus sum/count/min/max and a derived mean — no raw observations are retained.', kind: 'utility' },
    { id: 'observ-histograms:merge-history', name: 'Merge history', description: 'The report merges the live snapshot with the persisted previous-run snapshot in .ta/histograms.json (elementwise bucket counts, additive sum/count, min/max union) and writes the merged state back atomically.', kind: 'utility' },
    { id: 'observ-histograms:ascii-render', name: 'ASCII render', description: 'Each bucket renders as a # bar scaled to the bucket peak (max 24 chars) with absolute count and percentage of total, per histogram.', kind: 'report' },
  ],
  register(ctx) {
    const live = new Map<string, Hist>();

    for (const [event, phase] of PHASE_ENDS) {
      ctx.on(event, (payload: unknown) => {
        const ms = numField(payload, ['durationMs', 'duration', 'elapsedMs']);
        if (ms === null) return;
        const name = `phase.${phase}.ms`;
        const h = live.get(name) ?? newHist();
        observe(h, ms);
        live.set(name, h);
      });
    }

    const storeFile = path.join(ctx.config.artifactsDir, 'histograms.json');
    const section: ReporterSection = {
      id: 'observ-histograms',
      title: 'Histograms',
      order: 860,
      description: 'Fixed-bucket duration histograms merged across runs (.ta/histograms.json).',
      render: async (rctx) => {
        try {
          const file = path.join(rctx.config.artifactsDir, 'histograms.json');
          let prev: Record<string, Snapshot> = {};
          try {
            const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
            const h = parsed['histograms'];
            if (h !== null && typeof h === 'object' && !Array.isArray(h)) {
              prev = h as Record<string, Snapshot>;
            }
          } catch { /* no history yet */ }
          const merged: Record<string, Snapshot> = {};
          for (const [name, hist] of live) {
            const snap = snapshot(hist);
            merged[name] = prev[name] ? merge(snap, prev[name]) : snap;
          }
          for (const [name, snap] of Object.entries(prev)) {
            if (!merged[name]) merged[name] = snap; // history with no new observations this run
          }
          const names = Object.keys(merged);
          if (names.length === 0) {
            return '_No histogram observations yet — durations appear as phase-end events carry durationMs payloads._';
          }
          const doc = { generatedAt: new Date().toISOString(), bounds: [...BOUNDS], histograms: merged };
          const tmp = `${storeFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.mkdir(path.dirname(storeFile), { recursive: true });
          await fsp.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
          await fsp.rename(tmp, storeFile);
          const out = ['### Histograms', '', `Fixed bounds ${BOUNDS.map((b) => (b === Infinity ? '+Inf' : b)).join(' / ')} — merged across runs into .ta/histograms.json.`, ''];
          for (const name of names) out.push(...renderHist(name, merged[name]));
          out.push('');
          return out.join('\n');
        } catch (err) {
          return `_Histogram rendering failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
