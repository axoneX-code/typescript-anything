import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-slog-bridge — bridges console.* into the structured JSONL log. On
 * the first record:before of a run the five console methods (log, info, warn,
 * error, debug) are wrapped: the original method always runs first (console
 * semantics never change), then a `{ ts, level, msg, fields, runId, phase }`
 * line is appended to .ta/console.jsonl. app:exit restores the originals.
 * The bridge itself can never throw into user code.
 */

const METHOD_LEVEL: Record<string, string> = { log: 'info', info: 'info', warn: 'warn', error: 'error', debug: 'debug' };
const MAX_ARG_CHARS = 500;

type ConsoleFn = (...args: unknown[]) => void;

function safeArg(v: unknown): unknown {
  if (typeof v === 'string') return v.length > MAX_ARG_CHARS ? v.slice(0, MAX_ARG_CHARS) + '…' : v;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) return v;
  try {
    const s = JSON.stringify(v);
    return s !== undefined && s.length > MAX_ARG_CHARS ? s.slice(0, MAX_ARG_CHARS) + '…' : s;
  } catch {
    return String(v);
  }
}

const m: Module = {
  id: 'observ-slog-bridge',
  name: 'Console Bridge',
  category: 'observ',
  description: 'Bridges console.log/info/warn/error/debug into .ta/console.jsonl structured log lines tagged with the current run context, while keeping the original console behavior untouched and restorable.',
  keywords: ['console', 'bridge', 'logging', 'jsonl', 'observability'],
  features: [
    { id: 'observ-slog-bridge:console-intercept', name: 'Console intercept', description: 'Wraps console log/info/warn/error/debug on the first record:before; the original method is always invoked first so console output is byte-identical to an unbridged run.', kind: 'hook' },
    { id: 'observ-slog-bridge:level-mapping', name: 'Level mapping', description: 'console.log/info map to info, console.warn to warn, console.error to error and console.debug to debug, so downstream level filters work on bridged lines.', kind: 'utility' },
    { id: 'observ-slog-bridge:context-tag', name: 'Context tag', description: 'Every record:before arms a fresh runId; bridged lines carry runId and phase ("record" while a run is open, "ambient" otherwise) so noise during recording is separable.', kind: 'hook' },
    { id: 'observ-slog-bridge:safe-restore', name: 'Safe restore', description: 'The bridge never throws into user code (write failures are counted and dropped) and app:exit restores the pristine console methods; double installs are ignored.', kind: 'hook' },
  ],
  register(ctx) {
    const bridgeFile = path.join(ctx.config.artifactsDir, 'console.jsonl');
    const raw = ctx.config.raw;
    const enabled = raw['consoleBridge'] !== false;
    const originals = new Map<string, ConsoleFn>();
    let installed = false;
    let restored = false;
    let runSeq = 0;
    let runId: string | null = null;
    let phase = 'ambient';
    const stats = { written: 0, dropped: 0, perLevel: {} as Record<string, number> };
    let dirReady = false;

    function writeEntry(method: string, args: unknown[]): void {
      try {
        const level = METHOD_LEVEL[method] ?? 'info';
        const msg = args.length > 0 && typeof args[0] === 'string' ? safeArg(args[0]) : '';
        const fields = args.slice(1).map(safeArg);
        const line = { ts: new Date().toISOString(), level, method, msg, fields, runId, phase };
        const p = (dirReady ? Promise.resolve() : fsp.mkdir(path.dirname(bridgeFile), { recursive: true }))
          .then(() => { dirReady = true; return fsp.appendFile(bridgeFile, JSON.stringify(line) + '\n', 'utf8'); });
        p.then(() => {
          stats.written++;
          stats.perLevel[level] = (stats.perLevel[level] ?? 0) + 1;
        }).catch(() => { stats.dropped++; });
      } catch {
        stats.dropped++;
      }
    }

    function install(): void {
      if (installed || !enabled) return;
      const target = console as unknown as Record<string, ConsoleFn | undefined>;
      for (const method of Object.keys(METHOD_LEVEL)) {
        const orig = target[method];
        if (typeof orig !== 'function') continue;
        originals.set(method, orig);
        target[method] = (...args: unknown[]) => {
          orig(...args); // original behavior first — the bridge is additive
          writeEntry(method, args);
        };
      }
      installed = true;
    }

    ctx.on('record:before', () => {
      runSeq++;
      runId = `run-${runSeq}`;
      phase = 'record';
      install();
    });
    ctx.on('record:after', () => {
      phase = 'ambient';
    });
    ctx.on('app:exit', () => {
      try {
        if (installed && !restored) {
          const target = console as unknown as Record<string, ConsoleFn | undefined>;
          for (const [method, orig] of originals) target[method] = orig;
          restored = true;
        }
        if (stats.written > 0) {
          ctx.log.info(`slog-bridge: ${stats.written} console lines bridged to ${path.basename(bridgeFile)} (${stats.dropped} dropped)`);
        }
      } catch {
        // restoring must never fail loudly
      }
    });

    const section: ReporterSection = {
      id: 'observ-slog-bridge',
      title: 'Console bridge',
      order: 850,
      description: 'Summary of console.* lines bridged into .ta/console.jsonl.',
      render: async (rctx) => {
        const file = path.join(rctx.config.artifactsDir, 'console.jsonl');
        let text = '';
        try { text = await fsp.readFile(file, 'utf8'); } catch { /* not bridged yet */ }
        const perLevel: Record<string, number> = {};
        const perPhase: Record<string, number> = {};
        const perMessage: Record<string, number> = {};
        let lines = 0;
        for (const line of text.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          lines++;
          try {
            const row = JSON.parse(t) as Record<string, unknown>;
            const lvl = typeof row['level'] === 'string' ? row['level'] : 'unknown';
            const ph = typeof row['phase'] === 'string' ? row['phase'] : 'ambient';
            perLevel[lvl] = (perLevel[lvl] ?? 0) + 1;
            perPhase[ph] = (perPhase[ph] ?? 0) + 1;
            const msg = String(row['msg'] ?? '').slice(0, 60);
            if (msg) perMessage[msg] = (perMessage[msg] ?? 0) + 1;
          } catch { /* malformed line counted only */ }
        }
        if (lines === 0) {
          return '_No bridged console lines — the bridge arms on `record:before` (config `consoleBridge: false` disables it)._';
        }
        const top = [...Object.entries(perMessage)].sort((a, b) => b[1] - a[1]).slice(0, 5)
          .map(([m, n]) => `"${m}" (${n})`).join(', ');
        return [
          '### Console bridge',
          '',
          `**${lines} bridged console lines** in .ta/console.jsonl — bridge ${enabled ? 'enabled' : 'disabled by config'} and ${installed ? (restored ? 'restored' : 'armed') : 'not armed yet'}.`,
          '',
          '| level | lines |',
          '| --- | --- |',
          ...Object.keys(METHOD_LEVEL).map((lvl) => `| ${lvl} | ${perLevel[lvl] ?? 0} |`),
          '',
          `- phases: ${Object.entries(perPhase).map(([p, n]) => `${p} (${n})`).join(', ') || '-'}`,
          `- this run: ${stats.written} written, ${stats.dropped} dropped (write failures never surface in console output)`,
          `- top messages: ${top || '-'}`,
          '',
        ].join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
