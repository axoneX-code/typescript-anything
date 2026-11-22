import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module, ParsedArgs } from '../../types.js';

/**
 * observ-logs-tail — `ta logs` tails and filters every JSONL log artifact in
 * the artifacts dir (.ta/logs.jsonl, .ta/console.jsonl, .ta/spans.jsonl, …).
 * Lines can be filtered by minimum level, substring grep, event name and a
 * --since window (ISO timestamp or epoch seconds/milliseconds); the tail
 * keeps the last N matching lines across all files, and --count prints
 * per-file and per-level counts instead of the lines themselves.
 */

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const DEFAULT_LAST = 20;

function flagStr(args: ParsedArgs, name: string): string | null {
  const v = args.flags[name];
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function flagInt(args: ParsedArgs, name: string, dflt: number): number {
  const v = args.flags[name];
  if (typeof v === 'string' && v.length > 0 && /^\d+$/.test(v)) return Math.max(1, Number(v));
  return dflt;
}

function tsMs(row: Record<string, unknown>): number | null {
  const v = row['ts'];
  if (typeof v === 'number' && Number.isFinite(v)) return v > 1e12 ? v : v * 1000;
  if (typeof v === 'string') {
    const p = Date.parse(v);
    if (!Number.isNaN(p)) return p;
  }
  return null;
}

interface Entry {
  file: string;
  row: Record<string, unknown>;
  line: string;
}

const logsCommand: CommandSpec = {
  name: 'logs',
  summary: 'Tail and filter the JSONL log artifacts (.ta/*.jsonl) with level, grep, event and time-window filters.',
  usage: 'ta logs [--file <name>] [--level debug|info|warn|error] [--grep <text>] [--event <name>] [--since <iso|epoch>] [--last <n>] [--count]',
  description: 'Scans every .jsonl artifact (or one --file) for parseable JSON lines; --level keeps lines at or above a level (lines without a level field are dropped), --grep matches case-insensitive substrings, --event filters the event field, and --since keeps lines at or after an ISO or epoch timestamp. Default output is the last N (--last, default 20) matching lines; --count prints per-file and per-level totals.',
  run: async (args: ParsedArgs, ctx: CliContext): Promise<number> => {
    const dir = ctx.config.artifactsDir;
    let files: string[] = [];
    const one = flagStr(args, 'file');
    if (one) {
      files = [one.endsWith('.jsonl') ? one : `${one}.jsonl`];
    } else {
      try {
        const dirents = await fsp.readdir(dir, { withFileTypes: true });
        files = dirents.filter((d) => d.isFile() && d.name.endsWith('.jsonl')).map((d) => d.name).sort();
      } catch {
        ctx.log.error(`no artifacts dir at ${dir} — run any pipeline command first`);
        return 2;
      }
    }
    if (files.length === 0) {
      ctx.log.error(`no .jsonl log files in ${dir} — run record/replay/gate first`);
      return 2;
    }

    const entries: Entry[] = [];
    let malformed = 0;
    for (const name of files) {
      let text = '';
      try {
        text = await fsp.readFile(path.join(dir, name), 'utf8');
      } catch {
        ctx.log.warn(`logs: cannot read ${name} — skipped`);
        continue;
      }
      for (const line of text.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        try {
          entries.push({ file: name, row: JSON.parse(t) as Record<string, unknown>, line: t });
        } catch {
          malformed++;
        }
      }
    }

    const active: string[] = [];
    const minLevel = flagStr(args, 'level');
    let filtered = entries;
    if (minLevel) {
      const min = LEVELS[minLevel.toLowerCase()] ?? LEVELS[minLevel] ?? 0;
      active.push(`level >= ${minLevel}`);
      filtered = filtered.filter((e) => {
        const lvl = typeof e.row['level'] === 'string' ? e.row['level'].toLowerCase() : null;
        return lvl !== null && (LEVELS[lvl] ?? 0) >= min;
      });
    }
    const grep = flagStr(args, 'grep');
    if (grep) {
      active.push(`grep "${grep}"`);
      const needle = grep.toLowerCase();
      filtered = filtered.filter((e) => e.line.toLowerCase().includes(needle));
    }
    const eventName = flagStr(args, 'event');
    if (eventName) {
      active.push(`event = ${eventName}`);
      filtered = filtered.filter((e) => e.row['event'] === eventName);
    }
    const sinceRaw = flagStr(args, 'since');
    if (sinceRaw) {
      const num = Number(sinceRaw);
      const since = Number.isFinite(num) && num > 0 ? (num > 1e12 ? num : num * 1000) : Date.parse(sinceRaw);
      if (Number.isNaN(since)) {
        ctx.log.error(`logs: --since "${sinceRaw}" is neither an epoch nor an ISO timestamp`);
        return 2;
      }
      active.push(`since ${new Date(since).toISOString()}`);
      filtered = filtered.filter((e) => {
        const ts = tsMs(e.row);
        return ts !== null && ts >= since;
      });
    }

    const totalLines = entries.length;
    if (args.flags['count'] === true) {
      const perFile = new Map<string, number>();
      const perLevel = new Map<string, number>();
      for (const e of filtered) {
        perFile.set(e.file, (perFile.get(e.file) ?? 0) + 1);
        const lvl = typeof e.row['level'] === 'string' ? e.row['level'] : '(no level)';
        perLevel.set(lvl, (perLevel.get(lvl) ?? 0) + 1);
      }
      ctx.log.table([...perFile.entries()].map(([file, n]) => ({ file, matched: n })));
      ctx.log.info(`logs: ${filtered.length}/${totalLines} lines matched${malformed ? ` (${malformed} malformed skipped)` : ''}${active.length ? ` — filters: ${active.join(', ')}` : ''}`);
      for (const [lvl, n] of perLevel) ctx.log.info(`logs: level ${lvl}: ${n}`);
      return 0;
    }

    const last = flagInt(args, 'last', DEFAULT_LAST);
    const tail = filtered.slice(-last);
    for (const e of tail) {
      const ts = typeof e.row['ts'] === 'string' ? e.row['ts'] : typeof e.row['ts'] === 'number' ? new Date(e.row['ts'] > 1e12 ? e.row['ts'] : e.row['ts'] * 1000).toISOString() : '-';
      const lvl = typeof e.row['level'] === 'string' ? e.row['level'].toUpperCase().padEnd(5) : '     ';
      const ev = typeof e.row['event'] === 'string' ? e.row['event'] : typeof e.row['name'] === 'string' ? e.row['name'] : '-';
      const msg = typeof e.row['msg'] === 'string' ? e.row['msg'] : '';
      ctx.log.info(`${e.file}  ${ts}  ${lvl} ${ev}${msg ? `  ${msg.slice(0, 80)}` : ''}`);
    }
    ctx.log.info(`logs: tailed last ${tail.length} of ${filtered.length} matched lines (${totalLines} scanned across ${files.length} files${malformed ? `, ${malformed} malformed skipped` : ''})${active.length ? ` — filters: ${active.join(', ')}` : ''}`);
    return 0;
  },
};

const m: Module = {
  id: 'observ-logs-tail',
  name: 'Logs Tail',
  category: 'observ',
  description: 'Adds the `ta logs` command: tail, grep and time-window filtering across every JSONL log artifact in the artifacts dir, with a count-only mode for quick volume checks.',
  keywords: ['logs', 'tail', 'grep', 'filter', 'cli', 'observability'],
  features: [
    { id: 'observ-logs-tail:tail-lines', name: 'Tail lines', description: 'Prints the last N matching lines (--last, default 20) across all .ta/*.jsonl files with file, timestamp, level, event and msg columns; --file narrows to a single log.', kind: 'command' },
    { id: 'observ-logs-tail:filter-level', name: 'Filter by level', description: '--level keeps lines at or above the given level (debug < info < warn < error) and drops lines without a level field; --grep matches case-insensitive substrings and --event filters the event name exactly.', kind: 'command' },
    { id: 'observ-logs-tail:window-since', name: 'Time window', description: '--since accepts an ISO timestamp or epoch seconds/milliseconds and keeps lines whose ts (ISO or epoch) is at or after it; invalid windows exit 2 with a clear message.', kind: 'command' },
    { id: 'observ-logs-tail:count-mode', name: 'Count mode', description: '--count prints a per-file matched-counts table plus per-level totals instead of the lines, with a scanned/malformed/skipped summary.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(logsCommand);
  },
};

export default m;
