import type { Case, Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * report-svg-timeline — renders an SVG timeline of pipeline events: recorded
 * case activity (one tick per case, bucketed into lanes by phase), the gate
 * run (a time bar from startedAt + durationMs), and bench as a synthetic
 * post-gate lane when timing exists. The SVG is fenced inline and embedded
 * as a data-URI image for renderers that support it.
 */

interface Event { label: string; t: number; bucket: 'record' | 'replay' | 'verify' | 'bench'; durationMs: number }

const LANE_ORDER: ReadonlyArray<Event['bucket']> = ['record', 'replay', 'verify', 'bench'];
const LANE_COLORS: Record<Event['bucket'], string> = { record: '#3178c6', replay: '#2d7d3a', verify: '#b45309', bench: '#7c3aed' };

function eventsFrom(artifacts: ReportContext['artifacts']): Event[] {
  const events: Event[] = [];
  const push: Array<['record' | 'replay', Case[] | undefined]> = [['record', artifacts.cases], ['replay', artifacts.replay]];
  for (const [bucket, cases] of push) {
    for (const c of cases ?? []) {
      if (typeof c.ts === 'number' && Number.isFinite(c.ts)) {
        events.push({ label: `case ${c.unit}`, t: c.ts, bucket, durationMs: 0 });
      }
    }
  }
  if (artifacts.gate) {
    const start = Date.parse(artifacts.gate.startedAt);
    if (Number.isFinite(start)) {
      events.push({ label: 'gate', t: start, bucket: 'verify', durationMs: Math.max(0, artifacts.gate.durationMs) });
    }
  }
  const bench = artifacts.bench as { speedup?: number; ported?: { perOpMs?: number }; original?: { perOpMs?: number } } | undefined;
  if (bench && typeof bench.original?.perOpMs === 'number' && typeof bench.ported?.perOpMs === 'number' && events.length > 0) {
    const after = Math.max(...events.map((e) => e.t + e.durationMs));
    const total = (bench.original.perOpMs + bench.ported.perOpMs) * 1000;
    events.push({ label: 'bench', t: after, bucket: 'bench', durationMs: Math.max(1, total) });
  }
  return events;
}

function escapeXml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function renderSvg(events: readonly Event[]): string {
  const t0 = Math.min(...events.map((e) => e.t));
  const t1 = Math.max(...events.map((e) => e.t + e.durationMs));
  const span = Math.max(1, t1 - t0);
  const width = 900;
  const labelW = 92;
  const plotW = width - labelW - 16;
  const lanes = LANE_ORDER.filter((lane) => events.some((e) => e.bucket === lane));
  const laneH = 34;
  const height = 20 + lanes.length * laneH + 34;
  const x = (t: number): number => labelW + ((t - t0) / span) * plotW;
  const iso = (t: number): string => new Date(t).toISOString();
  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" font-family="ui-monospace,monospace" font-size="11">`);
  parts.push(`<text x="${labelW}" y="14" fill="#333">pipeline timeline — ${events.length} event(s), span ${span >= 1000 ? `${(span / 1000).toFixed(1)}s` : `${span}ms`}</text>`);
  lanes.forEach((lane, i) => {
    const y = 24 + i * laneH + laneH / 2;
    parts.push(`<text x="8" y="${y + 4}" fill="${LANE_COLORS[lane]}">${lane}</text>`);
    parts.push(`<line x1="${labelW}" y1="${y + 10}" x2="${width - 8}" y2="${y + 10}" stroke="#eee"/>`);
    for (const e of events.filter((ev) => ev.bucket === lane)) {
      const ex = x(e.t);
      if (e.durationMs > 0) {
        const w = Math.max(3, x(e.t + e.durationMs) - ex);
        parts.push(`<rect x="${ex.toFixed(1)}" y="${y - 6}" width="${w.toFixed(1)}" height="12" rx="2" fill="${LANE_COLORS[lane]}" opacity="0.85"/>`);
        parts.push(`<text x="${ex.toFixed(1)}" y="${y - 10}" fill="${LANE_COLORS[lane]}">${escapeXml(e.label)} (${e.durationMs}ms)</text>`);
      } else {
        parts.push(`<rect x="${ex.toFixed(1)}" y="${y - 2}" width="3" height="6" fill="${LANE_COLORS[lane]}" opacity="0.6"/>`);
      }
    }
  });
  const axisY = 24 + lanes.length * laneH + 10;
  parts.push(`<line x1="${labelW}" y1="${axisY}" x2="${width - 8}" y2="${axisY}" stroke="#999"/>`);
  parts.push(`<text x="${labelW}" y="${axisY + 14}" fill="#666">${iso(t0)}</text>`);
  parts.push(`<text x="${width - 8}" y="${axisY + 14}" fill="#666" text-anchor="end">${iso(t1)}</text>`);
  parts.push('</svg>');
  return parts.join('\n');
}

const timelineSection: ReporterSection = {
  id: 'report-svg-timeline',
  title: 'Pipeline timeline (SVG)',
  order: 660,
  description: 'SVG timeline of pipeline events: case activity lanes, the gate time bar, and a synthetic bench lane — embedded inline and as a data-URI image.',
  render: (rctx: ReportContext): string => {
    const events = eventsFrom(rctx.artifacts);
    if (events.length === 0) {
      return '_SVG timeline: no timed events yet — run `ta record`/`ta gate` to plot case activity and the gate bar._';
    }
    const svg = renderSvg(events);
    const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
    const lanes = LANE_ORDER.filter((lane) => events.some((e) => e.bucket === lane)).join(', ');
    const lines: string[] = ['### Pipeline timeline (SVG)', ''];
    lines.push(`- lanes: ${lanes} — case ticks plus duration bars (gate${events.some((e) => e.bucket === 'bench') ? ', bench' : ''})`);
    lines.push(`- events: ${events.length} plotted on a wall-clock axis`);
    lines.push('');
    lines.push(`![pipeline timeline](${dataUri})`);
    lines.push('');
    lines.push('```svg');
    lines.push(svg);
    lines.push('```');
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'report-svg-timeline',
  name: 'SVG Timeline',
  category: 'report',
  description: 'Renders the pipeline run as an SVG timeline: per-phase event lanes (record/replay case ticks, the gate duration bar, a synthetic bench lane), a wall-clock axis with ISO endpoints, embedded both inline and as a data-URI image.',
  keywords: ['svg', 'timeline', 'visualization', 'report', 'events'],
  features: [
    { id: 'report-svg-timeline:events', name: 'Event sourcing', description: 'Events come from real artifact data: Case.ts timestamps for record/replay, gate startedAt + durationMs for the verify bar, and bench per-op totals as a synthetic post-gate lane.', kind: 'report' },
    { id: 'report-svg-timeline:bucket-lanes', name: 'Bucket lanes', description: 'Events bucket into record/replay/verify/bench lanes with per-lane colors; only non-empty lanes render, with case ticks vs duration bars distinguished.', kind: 'report' },
    { id: 'report-svg-timeline:svg-render', name: 'SVG render', description: 'A viewBox-scaled 900-wide SVG with XML-escaped labels, an axis line and ISO endpoint timestamps; bar labels carry durations.', kind: 'report' },
    { id: 'report-svg-timeline:data-uri-embed', name: 'Data-URI embed', description: 'The same SVG ships base64-encoded as a data:image/svg+xml image link, plus the raw fenced SVG for markdown renderers that inline either form.', kind: 'report' },
  ],
  register(ctx) {
    try { ctx.registerReporter(timelineSection); } catch (err) { ctx.log.warn(`report-svg-timeline: registration failed: ${String(err)}`); }
  },
};

export { eventsFrom, renderSvg };
export default m;
