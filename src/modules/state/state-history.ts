import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * state-history — append-only operation history at .ta/state-history.jsonl:
 * every pipeline "after" event is appended with a timestamp and a human
 * annotation derived from the payload; the log is truncated at 500 entries;
 * and a report section replays the timeline (per-event counts + newest
 * entries) into the generated report.
 */

const FILE = 'state-history.jsonl';
const MAX_ENTRIES = 500;

const EVENTS: readonly EventName[] = [
  'record:after', 'replay:after', 'diff:after', 'gate:after',
  'bench:after', 'fuzz:after', 'port:after', 'report:before',
];

const NOTES: Readonly<Record<string, string>> = {
  'record:after': 'recorded evidence cases',
  'replay:after': 'replayed recorded cases',
  'diff:after': 'compared JS vs TS outputs',
  'gate:after': 'ran the gate',
  'bench:after': 'ran benchmarks',
  'fuzz:after': 'ran the fuzzer',
  'port:after': 'ported sources to TypeScript',
  'report:before': 'started report rendering',
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** annotate: a human note plus numeric/boolean meta lifted conservatively from the payload. */
function annotate(event: string, payload: unknown): { note: string; meta: Record<string, unknown> } {
  const meta: Record<string, unknown> = {};
  if (isRecord(payload)) {
    for (const k of ['total', 'cases', 'files', 'modules', 'features', 'durationMs', 'passed']) {
      const v = payload[k];
      if (typeof v === 'number' || typeof v === 'boolean') meta[k] = v;
    }
  }
  return { note: NOTES[event] ?? 'pipeline event', meta };
}

/** append: JSONL entry {ts, event, note, meta}; then truncate to the newest MAX_ENTRIES lines. */
async function appendEntry(dir: string, event: EventName, payload: unknown): Promise<void> {
  const file = path.join(dir, FILE);
  const { note, meta } = annotate(event, payload);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.appendFile(file, `${JSON.stringify({ ts: new Date().toISOString(), event, note, meta })}\n`, 'utf8');
  let lines: string[] = [];
  try {
    lines = (await fsp.readFile(file, 'utf8')).split('\n').filter((l) => l.trim().length > 0);
  } catch {
    return; // the file vanished mid-append — the next entry starts it over
  }
  if (lines.length > MAX_ENTRIES) {
    const tmp = `${file}.tmp-${process.pid}`;
    await fsp.writeFile(tmp, `${lines.slice(-MAX_ENTRIES).join('\n')}\n`, 'utf8');
    await fsp.rename(tmp, file);
  }
}

async function readEntries(dir: string): Promise<Record<string, unknown>[]> {
  try {
    const lines = (await fsp.readFile(path.join(dir, FILE), 'utf8')).split('\n').filter((l) => l.trim().length > 0);
    return lines
      .map((l) => {
        try {
          return JSON.parse(l) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((e): e is Record<string, unknown> => e !== null);
  } catch {
    return [];
  }
}

const historySection: ReporterSection = {
  id: 'state-history',
  title: 'Operation history',
  order: 640,
  description: 'Replays the append-only .ta/state-history.jsonl timeline: per-event counts and the newest annotated entries.',
  async render(rctx): Promise<string> {
    const entries = await readEntries(rctx.config.artifactsDir);
    if (entries.length === 0) {
      return '_No operation history yet — run a record, gate, or diff pipeline to populate .ta/state-history.jsonl._';
    }
    const counts = new Map<string, number>();
    for (const e of entries) {
      const k = String(e['event']);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const out: string[] = ['### Operation history (replay)', '', '| event | times |', '| --- | --- |'];
    for (const [k, n] of [...counts.entries()].sort((x, y) => y[1] - x[1])) out.push(`| \`${k}\` | ${n} |`);
    out.push('', `Newest ${Math.min(8, entries.length)} of ${entries.length} entries:`);
    for (const e of entries.slice(-8)) {
      const meta = isRecord(e['meta']) && Object.keys(e['meta']).length > 0 ? ` (${JSON.stringify(e['meta'])})` : '';
      out.push(`- ${String(e['ts'])} — **${String(e['event'])}**: ${String(e['note'])}${meta}`);
    }
    out.push('', `_Append-only log truncated at ${MAX_ENTRIES} entries; source: .ta/${FILE}._`);
    return out.join('\n');
  },
};

const m: Module = {
  id: 'state-history',
  name: 'History',
  category: 'state',
  description: 'Append-only .ta/state-history.jsonl operation history: pipeline events are appended with human annotations, truncated at 500 entries, and replayed as a report section with per-event counts.',
  keywords: ['history', 'append-only', 'timeline', 'replay', 'audit'],
  features: [
    { id: 'state-history:append', name: 'Append', description: 'Subscribes to the eight pipeline "after"/start events and appends one JSONL entry {ts, event, note, meta} each — append-only, never rewritten except by truncation.', kind: 'hook' },
    { id: 'state-history:replay', name: 'Replay', description: 'The report section replays the timeline: a per-event count table plus the newest 8 annotated entries rendered chronologically.', kind: 'report' },
    { id: 'state-history:truncate', name: 'Truncate', description: 'After every append the log is capped at the 500 newest lines via an atomic temp-file rewrite, so the history stays bounded.', kind: 'policy' },
    { id: 'state-history:annotate', name: 'Annotate', description: 'Each entry carries a human note (event → action phrase) and conservative meta lifted from the payload (total, cases, files, durationMs, passed) for later reading.', kind: 'utility' },
  ],
  register(ctx) {
    const dir = ctx.config.artifactsDir;
    for (const ev of EVENTS) {
      ctx.on(ev, async (payload: unknown) => {
        try {
          await appendEntry(dir, ev, payload);
        } catch {
          // history is best-effort: it must never break the pipeline that emits the event
        }
      });
    }
    ctx.registerReporter(historySection);
  },
};

export default m;
