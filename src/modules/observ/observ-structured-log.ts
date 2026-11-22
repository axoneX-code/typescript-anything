import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * observ-structured-log — JSONL structured logging for every pipeline event:
 * each bus event becomes one `{ ts, level, event, msg, fields }` line appended to
 * .ta/logs.jsonl through a level filter, 1-in-N debug sampling, and secret
 * redaction of field values before anything touches disk.
 */

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const REDACTORS: ReadonlyArray<{ id: string; re: RegExp; out: string }> = [
  { id: 'bearer', re: /\b[Bb]earer\s+[A-Za-z0-9\-._~+/]+=*/g, out: '[REDACTED-BEARER]' },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g, out: '[REDACTED-JWT]' },
  { id: 'aws-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, out: '[REDACTED-AWS-KEY]' },
  { id: 'secret-assign', re: /\b(password|secret|token|api[_-]?key)\b\s*[:=]\s*["'`][^"'`\n]{4,}["'`]/gi, out: '[REDACTED-SECRET]' },
];

function redactString(s: string): { text: string; hits: number } {
  let text = s;
  let hits = 0;
  for (const r of REDACTORS) {
    const found = text.match(r.re);
    if (found && found.length > 0) {
      hits += found.length;
      text = text.replace(r.re, r.out);
    }
  }
  return { text, hits };
}

/** Depth-capped redaction of any JSON-able field value; returns a scrubbed copy. */
function redactValue(v: unknown, depth = 0): { value: unknown; hits: number } {
  if (typeof v === 'string') {
    const { text, hits } = redactString(v);
    return { value: text, hits };
  }
  if (depth > 5) return { value: v, hits: 0 };
  if (Array.isArray(v)) {
    let hits = 0;
    const out = v.map((el) => {
      const r = redactValue(el, depth + 1);
      hits += r.hits;
      return r.value;
    });
    return { value: out, hits };
  }
  if (v !== null && typeof v === 'object') {
    let hits = 0;
    const out: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const r = redactValue(val, depth + 1);
      out[k] = r.value;
      hits += r.hits;
    }
    return { value: out, hits };
  }
  return { value: v, hits: 0 };
}

/** One-word level per event: phase boundaries are info, per-item events are debug. */
const EVENT_LEVEL: Record<EventName, string> = {
  'analyze:start': 'info', 'analyze:file': 'debug', 'analyze:end': 'info',
  'record:before': 'info', 'record:case': 'debug', 'record:after': 'info',
  'replay:before': 'info', 'replay:case': 'debug', 'replay:after': 'info',
  'diff:before': 'info', 'diff:case': 'debug', 'diff:after': 'info',
  'gate:before': 'info', 'gate:check': 'debug', 'gate:after': 'info',
  'bench:before': 'info', 'bench:after': 'info', 'fuzz:before': 'info',
  'fuzz:case': 'debug', 'fuzz:after': 'info', 'port:before': 'info',
  'port:file': 'debug', 'port:after': 'info', 'report:before': 'info',
  'report:after': 'info', 'watch:change': 'debug', 'ci:summary': 'info', 'app:exit': 'info',
};

const FIELD_KEYS: readonly string[] = ['id', 'unit', 'check', 'status', 'file', 'path', 'name', 'passed', 'durationMs', 'total', 'divergent'];
function fieldsFrom(payload: unknown): { msg: string; extra: Record<string, unknown> } {
  const extra: Record<string, unknown> = {};
  let subject = '';
  if (payload !== null && typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    for (const k of FIELD_KEYS) if (k in p) extra[k] = p[k];
    for (const key of ['case', 'row']) {
      const inner = p[key];
      if (inner !== null && typeof inner === 'object') {
        const c = inner as Record<string, unknown>;
        for (const k of FIELD_KEYS) if (k in c) extra[k] = c[k];
      }
    }
    subject = String(p['unit'] ?? p['check'] ?? p['file'] ?? p['path'] ?? p['id'] ?? '');
  }
  return { msg: subject, extra };
}

const m: Module = {
  id: 'observ-structured-log',
  name: 'Structured Log',
  category: 'observ',
  description: 'Writes every pipeline event as a redacted JSONL log line with level filtering and debug sampling, and reports per-level log statistics. Log level and sample rate are tunable via raw config keys logLevel / logSample.',
  keywords: ['logging', 'jsonl', 'levels', 'redaction', 'sampling', 'observability'],
  features: [
    { id: 'observ-structured-log:structured-fields', name: 'Structured fields', description: 'Every logged line carries ts, level, event, msg plus a fields object with the id/unit/check/status/path/durationMs picked from the event payload.', kind: 'hook' },
    { id: 'observ-structured-log:level-filter', name: 'Level filter', description: 'Lines below the configured minimum level (raw.logLevel, default info) are dropped before ever touching disk; a failed gate run escalates its gate:after line to error.', kind: 'hook' },
    { id: 'observ-structured-log:debug-sampling', name: 'Debug sampling', description: 'Debug-level per-item lines (record:case, gate:check, ...) are deterministically sampled 1-in-N (raw.logSample, default 5) so high-volume runs do not bloat the log.', kind: 'hook' },
    { id: 'observ-structured-log:secret-redaction', name: 'Secret redaction', description: 'Bearer tokens, JWTs, AWS-style keys, and secret assignments are scrubbed from msg and every field value before the line is appended, with a per-line redacted hit count.', kind: 'policy' },
    { id: 'observ-structured-log:log-summary', name: 'Log summary', description: 'Report section counting lines per level and per event, redaction totals, malformed lines, and the logs.jsonl byte size.', kind: 'report' },
  ],
  register(ctx) {
    const logFile = path.join(ctx.config.artifactsDir, 'logs.jsonl');
    const raw = ctx.config.raw;
    const minLevel = typeof raw['logLevel'] === 'string' && raw['logLevel'] in LEVELS ? raw['logLevel'] : 'info';
    const sampleEvery = typeof raw['logSample'] === 'number' && raw['logSample'] >= 1 ? Math.floor(raw['logSample']) : 5;
    const stats = { written: 0, droppedLevel: 0, droppedSample: 0, redactions: 0, perLevel: {} as Record<string, number> };
    let debugSeen = 0;
    let dirReady = false;

    async function write(level: string, event: string, msg: string, extra: Record<string, unknown>): Promise<void> {
      try {
        if ((LEVELS[level] ?? 20) < (LEVELS[minLevel] ?? 20)) { stats.droppedLevel++; return; }
        if (level === 'debug' && ++debugSeen % sampleEvery !== 0) { stats.droppedSample++; return; }
        const msgR = redactString(msg);
        const fieldR = redactValue(extra);
        const line = {
          ts: new Date().toISOString(), level, event, msg: msgR.text,
          fields: fieldR.value as Record<string, unknown>, redacted: msgR.hits + fieldR.hits,
        };
        stats.redactions += line.redacted;
        if (!dirReady) {
          await fsp.mkdir(path.dirname(logFile), { recursive: true });
          dirReady = true;
        }
        await fsp.appendFile(logFile, JSON.stringify(line) + '\n', 'utf8');
        stats.written++;
        stats.perLevel[level] = (stats.perLevel[level] ?? 0) + 1;
      } catch {
        // disk hiccup: the pipeline must never stall on a log write
      }
    }

    for (const event of Object.keys(EVENT_LEVEL) as EventName[]) {
      const level = EVENT_LEVEL[event];
      ctx.on(event, (payload: unknown) => {
        const { msg, extra } = fieldsFrom(payload);
        const lv = event === 'gate:after' && payload !== null && typeof payload === 'object'
          && (payload as Record<string, unknown>)['passed'] === false ? 'error' : level;
        void write(lv, event, msg, extra);
      });
    }

    const section: ReporterSection = {
      id: 'observ-structured-log',
      title: 'Structured log',
      order: 810,
      description: 'Per-level and per-event line counts from .ta/logs.jsonl plus live sampling and redaction counters.',
      render: async (rctx) => {
        const file = path.join(rctx.config.artifactsDir, 'logs.jsonl');
        let text = '';
        try { text = await fsp.readFile(file, 'utf8'); } catch { /* no log yet */ }
        const perLevel: Record<string, number> = {};
        const perEvent: Record<string, number> = {};
        let lines = 0, malformed = 0, redactedLines = 0, redactedHits = 0;
        for (const rawLine of text.split('\n')) {
          const t = rawLine.trim();
          if (!t) continue;
          lines++;
          try {
            const row = JSON.parse(t) as Record<string, unknown>;
            const lvl = typeof row['level'] === 'string' ? row['level'] : 'unknown';
            const ev = typeof row['event'] === 'string' ? row['event'] : '-';
            perLevel[lvl] = (perLevel[lvl] ?? 0) + 1;
            perEvent[ev] = (perEvent[ev] ?? 0) + 1;
            if (typeof row['redacted'] === 'number' && row['redacted'] > 0) { redactedLines++; redactedHits += row['redacted']; }
          } catch { malformed++; }
        }
        if (lines === 0) {
          return '_No structured log lines yet — register this module and run any pipeline command to fill .ta/logs.jsonl._';
        }
        const top = [...Object.entries(perEvent)].sort((a, b) => b[1] - a[1]).slice(0, 6)
          .map(([ev, n]) => `${ev} (${n})`).join(', ');
        const bytes = Buffer.byteLength(text, 'utf8');
        return [
          '### Structured log',
          '',
          `**${lines} lines** (${bytes} bytes) in .ta/logs.jsonl — min level \`${minLevel}\`, debug sample 1-in-${sampleEvery}.`,
          '',
          '| level | lines |',
          '| --- | --- |',
          ...Object.keys(LEVELS).map((lvl) => `| ${lvl} | ${perLevel[lvl] ?? 0} |`),
          `| (malformed) | ${malformed} |`,
          '',
          `- top events: ${top}`,
          `- redaction: ${redactedHits} hits across ${redactedLines} lines (this run: ${stats.redactions} hits, ${stats.droppedLevel} filtered, ${stats.droppedSample} sampled out)`,
          '',
        ].join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
