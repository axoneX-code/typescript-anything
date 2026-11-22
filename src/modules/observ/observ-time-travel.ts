import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-time-travel — timeline view of recorded pipeline events. Every
 * timestamped JSONL artifact in the artifacts dir (.ta/logs.jsonl ISO ts,
 * .ta/spans.jsonl unix-nano startTimeUnixNano, .ta/cases.jsonl epoch ts) is
 * merged into one time-ordered stream, sliced into adaptive time buckets,
 * rendered as one ASCII bar per bucket (scaled to the busiest bucket), with
 * explicit gap markers wherever consecutive events sit further apart than
 * three bucket widths. Timestamps are printed as offsets from t0.
 */

interface TimePoint {
  tsMs: number;
  file: string;
  label: string;
}

/** Parse a timestamp from a row value: epoch ms, epoch s, ISO string, or unix-nano string. */
function tsMsOf(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) {
    if (v > 1e12) return v;
    if (v > 1e9) return v * 1000;
    return null;
  }
  if (typeof v === 'string') {
    if (/^\d{16,}$/.test(v)) return Number(v) / 1e6; // unix nano, as written by the tracer
    const parsed = Date.parse(v);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return null;
}

function tsFromRow(row: Record<string, unknown>): number | null {
  for (const key of ['ts', 'startTimeUnixNano', 'timeUnixNano']) {
    const ts = tsMsOf(row[key]);
    if (ts !== null) return ts;
  }
  return null;
}

function labelOf(row: Record<string, unknown>): string {
  for (const key of ['event', 'name', 'unit', 'level']) {
    const v = row[key];
    if (typeof v === 'string' && v) return v;
  }
  return 'event';
}

const BAR_MAX = 28;

const m: Module = {
  id: 'observ-time-travel',
  name: 'Time Travel',
  category: 'observ',
  description: 'Renders a timeline of the recorded pipeline events: every timestamped JSONL artifact is merged into one stream, bucketed into adaptive time slices with ASCII bars, and annotated with gap markers and t0-relative offsets.',
  keywords: ['timeline', 'time-travel', 'buckets', 'gaps', 'observability'],
  features: [
    { id: 'observ-time-travel:timeline-build', name: 'Timeline build', description: 'Merges every .ta/*.jsonl artifact row that carries ts (ISO or epoch) or startTimeUnixNano (unix-nano) into one time-ordered stream with the source file and an event/name/unit/level label per point.', kind: 'report' },
    { id: 'observ-time-travel:bucket-bars', name: 'Bucket bars', description: 'The stream is sliced into adaptive buckets (span/40, floored at 1s) and each bucket renders one ASCII bar scaled to the busiest bucket, with the event count and contributing files.', kind: 'report' },
    { id: 'observ-time-travel:gap-detect', name: 'Gap detection', description: 'Wherever consecutive events sit further apart than three bucket widths, a `··· gap Ns ···` marker is inserted so idle stretches between pipeline phases are explicit.', kind: 'utility' },
    { id: 'observ-time-travel:relative-render', name: 'Relative render', description: 'Bucket timestamps print as +offset from t0 (the earliest observed event) so the timeline reads the same regardless of wall-clock epoch.', kind: 'report' },
  ],
  register(ctx) {
    const section: ReporterSection = {
      id: 'observ-time-travel',
      title: 'Time travel timeline',
      order: 910,
      description: 'Time-bucketed, gap-annotated timeline of all timestamped pipeline artifacts.',
      render: async (rctx) => {
        try {
          const dir = rctx.config.artifactsDir;
          let files: string[] = [];
          try {
            const dirents = await fsp.readdir(dir, { withFileTypes: true });
            files = dirents.filter((d) => d.isFile() && d.name.endsWith('.jsonl')).map((d) => d.name).sort();
          } catch { /* no artifacts dir yet */ }
          const points: TimePoint[] = [];
          let malformed = 0;
          for (const name of files) {
            let text = '';
            try {
              text = await fsp.readFile(path.join(dir, name), 'utf8');
            } catch { continue; }
            for (const line of text.split('\n')) {
              const t = line.trim();
              if (!t) continue;
              try {
                const row = JSON.parse(t) as Record<string, unknown>;
                const ts = tsFromRow(row);
                if (ts === null) continue;
                points.push({ tsMs: ts, file: name, label: labelOf(row) });
              } catch { malformed++; }
            }
          }
          points.sort((a, b) => a.tsMs - b.tsMs);
          if (points.length === 0) {
            return '_No timestamped events yet — the timeline fills from .ta/logs.jsonl, .ta/spans.jsonl and .ta/cases.jsonl._';
          }
          const t0 = points[0].tsMs;
          const t1 = points[points.length - 1].tsMs;
          const span = Math.max(1000, t1 - t0);
          const width = Math.max(1000, Math.round(span / 40));
          const gapThreshold = Math.max(3 * width, 5000);

          interface Bucket { count: number; files: Map<string, number>; gapBefore: number | null }
          const buckets: Bucket[] = [];
          const idxOf = (ts: number): number => Math.floor((ts - t0) / width);
          let prevTs: number | null = null;
          for (const p of points) {
            const idx = idxOf(p.tsMs);
            const gap = prevTs !== null && p.tsMs - prevTs > gapThreshold ? p.tsMs - prevTs : null;
            prevTs = p.tsMs;
            while (buckets.length <= idx) buckets.push({ count: 0, files: new Map(), gapBefore: null });
            const b = buckets[idx];
            b.count++;
            b.files.set(p.file, (b.files.get(p.file) ?? 0) + 1);
            if (gap !== null && idx > 0) b.gapBefore = gap;
          }
          const peak = Math.max(...buckets.map((b) => b.count), 1);
          const out = [
            '### Time travel timeline',
            '',
            `**${points.length} events** from ${files.length} JSONL artifacts spanning ${(span / 1000).toFixed(1)}s${malformed ? ` (${malformed} malformed lines skipped)` : ''} — bucket width ${(width / 1000).toFixed(1)}s.`,
            '',
            '```',
          ];
          for (let i = 0; i < buckets.length; i++) {
            const b = buckets[i];
            if (b.count === 0) continue;
            if (b.gapBefore !== null) out.push(`··· gap ${(b.gapBefore / 1000).toFixed(1)}s ···`);
            const bar = '#'.repeat(Math.max(1, Math.round((b.count / peak) * BAR_MAX)));
            const topFiles = [...b.files.entries()].sort((x, y) => y[1] - x[1]).slice(0, 2)
              .map(([f, n]) => `${f} ${n}`).join(', ');
            out.push(`  +${((i * width) / 1000).toFixed(1)}s  ${String(b.count).padStart(3)}  ${bar.padEnd(BAR_MAX)}  ${topFiles}`);
          }
          out.push('```');
          out.push('');
          out.push(`- t0 = ${new Date(t0).toISOString()}; buckets are +offset from t0 (relative-render).`);
          out.push('');
          return out.join('\n');
        } catch (err) {
          return `_Timeline rendering failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
