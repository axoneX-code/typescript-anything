import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * state-events-log — structured event log at .ta/state-events.jsonl: every
 * subscribed pipeline event is appended as one JSON line with a level
 * (debug/info/warn/error) derived from the event and payload; the log
 * rotates to .1 past a byte cap; and a report section filters by a
 * configurable minimum level and renders the tail as a table.
 */

const FILE = 'state-events.jsonl';
const ROTATED = 'state-events.jsonl.1';
const ROTATE_BYTES = 256 * 1024;
const LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type Level = (typeof LEVELS)[number];

const EVENTS: readonly EventName[] = [
  'analyze:start', 'analyze:end', 'record:before', 'record:after',
  'replay:before', 'replay:after', 'diff:before', 'diff:after',
  'gate:before', 'gate:check', 'gate:after', 'bench:before', 'bench:after',
  'fuzz:before', 'fuzz:after', 'port:before', 'port:after',
  'report:before', 'report:after', 'watch:change', 'ci:summary', 'app:exit',
];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Level per event: failed gates are errors, failed checks are warns, unit-level events are debug. */
function levelFor(event: EventName, payload: unknown): Level {
  if (event === 'gate:after') return isRecord(payload) && payload['passed'] === false ? 'error' : 'info';
  if (event === 'gate:check') return isRecord(payload) && payload['status'] === 'fail' ? 'warn' : 'debug';
  switch (event) {
    case 'analyze:start': case 'analyze:end': case 'record:before': case 'replay:before':
    case 'diff:before': case 'gate:before': case 'bench:before': case 'fuzz:before':
    case 'port:before': case 'report:before':
      return 'debug';
    default:
      return 'info';
  }
}

interface LogEntry { ts: string; level: Level; event: string; msg: string }

/** append one structured line; rotate the log to .1 when it grows past the byte cap. */
async function appendEvent(dir: string, event: EventName, payload: unknown): Promise<void> {
  const file = path.join(dir, FILE);
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level: levelFor(event, payload),
    event,
    msg: isRecord(payload) ? `${Object.keys(payload).slice(0, 4).join(',')}${Object.keys(payload).length > 4 ? '…' : ''}` : 'pipeline event',
  };
  await fsp.mkdir(dir, { recursive: true });
  await fsp.appendFile(file, `${JSON.stringify(entry)}\n`, 'utf8');
  const st = await fsp.stat(file).catch(() => null);
  if (st !== null && st.size > ROTATE_BYTES) {
    await fsp.rm(path.join(dir, ROTATED), { force: true }).catch(() => undefined);
    await fsp.rename(file, path.join(dir, ROTATED));
  }
}

async function readEntries(dir: string): Promise<LogEntry[]> {
  const out: LogEntry[] = [];
  for (const name of [ROTATED, FILE]) {
    let text = '';
    try {
      text = await fsp.readFile(path.join(dir, name), 'utf8');
    } catch {
      continue; // rotation slot not present yet
    }
    for (const line of text.split('\n')) {
      if (line.trim().length === 0) continue;
      try {
        const e = JSON.parse(line) as Record<string, unknown>;
        if (typeof e['ts'] === 'string' && typeof e['event'] === 'string') {
          const lvl = LEVELS.includes(e['level'] as Level) ? (e['level'] as Level) : 'info';
          out.push({ ts: e['ts'], level: lvl, event: e['event'], msg: typeof e['msg'] === 'string' ? e['msg'] : '' });
        }
      } catch {
        // skip torn lines from concurrent appenders
      }
    }
  }
  return out;
}

function levelKnob(raw: Record<string, unknown>): Level {
  const v = raw['eventsMinLevel'];
  return typeof v === 'string' && (LEVELS as readonly string[]).includes(v) ? (v as Level) : 'info';
}

const eventsSection: ReporterSection = {
  id: 'state-events-log',
  title: 'Events log',
  order: 660,
  description: 'Structured .ta/state-events.jsonl tail, level-filtered (config raw.eventsMinLevel, default info) and capped by raw.eventsTail (default 25).',
  async render(rctx): Promise<string> {
    const min = levelKnob(rctx.config.raw);
    const tailRaw = rctx.config.raw['eventsTail'];
    const tailN = typeof tailRaw === 'number' && Number.isFinite(tailRaw) && tailRaw >= 1 ? Math.floor(tailRaw) : 25;
    const entries = (await readEntries(rctx.config.artifactsDir)).filter((e) => LEVELS.indexOf(e.level) >= LEVELS.indexOf(min));
    if (entries.length === 0) {
      return '_No events logged yet — run any pipeline command to populate .ta/state-events.jsonl._';
    }
    const counts = new Map<Level, number>();
    for (const e of entries) counts.set(e.level, (counts.get(e.level) ?? 0) + 1);
    const out: string[] = [`### Events log (filtered ≥ ${min}, tail ${Math.min(tailN, entries.length)} of ${entries.length})`, ''];
    out.push(`Levels across the whole log: ${LEVELS.map((l) => `${l} ${counts.get(l) ?? 0}`).join(' · ')}`);
    out.push('');
    out.push('| ts | level | event | keys |');
    out.push('| --- | --- | --- | --- |');
    for (const e of entries.slice(-tailN)) out.push(`| ${e.ts} | ${e.level} | \`${e.event}\` | ${e.msg} |`);
    out.push('');
    out.push('_Log rotates to .ta/state-events.jsonl.1 past 256KB; source: .ta/state-events.jsonl._');
    return out.join('\n');
  },
};

const m: Module = {
  id: 'state-events-log',
  name: 'Events Log',
  category: 'state',
  description: 'A structured .ta/state-events.jsonl log: pipeline events are appended with derived levels (failed gates are errors, failed checks warns), level-filtered and tailed into a report section, and rotated past a byte cap.',
  keywords: ['events', 'log', 'levels', 'rotate', 'tail'],
  features: [
    { id: 'state-events-log:append', name: 'Leveled append', description: '22 pipeline events append one JSON line each {ts, level, event, msg}; the level is derived from the event class and its payload (failed gate → error, failed check → warn, unit-level → debug).', kind: 'hook' },
    { id: 'state-events-log:filter', name: 'Level filter', description: 'The report section filters entries at or above raw.eventsMinLevel (default info) using the debug < info < warn < error ordering.', kind: 'report' },
    { id: 'state-events-log:tail', name: 'Tail view', description: 'The section renders the newest raw.eventsTail (default 25) entries as a markdown table with per-level counts over the full log, rotated slot included.', kind: 'report' },
    { id: 'state-events-log:rotate', name: 'Rotate', description: 'When the log grows past 256KB it is renamed to .ta/state-events.jsonl.1 (previous rotation removed), keeping one archived generation alongside the live log.', kind: 'policy' },
  ],
  register(ctx) {
    const dir = ctx.config.artifactsDir;
    for (const ev of EVENTS) {
      ctx.on(ev, async (payload: unknown) => {
        try {
          await appendEvent(dir, ev, payload);
        } catch {
          // logging must never break the pipeline that emitted the event
        }
      });
    }
    ctx.registerReporter(eventsSection);
  },
};

export default m;
