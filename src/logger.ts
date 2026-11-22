import type { Logger } from './types.js';

export function createLogger(level: 'debug' | 'info' | 'warn' | 'error' | 'silent' = 'info', json = false): Logger {
  const order = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 } as const;
  const threshold = order[level];
  const emit = (lvl: 'debug' | 'info' | 'warn' | 'error', msg: string, args: unknown[]): void => {
    if (order[lvl] < threshold) return;
    if (json) {
      const payload = { ts: new Date().toISOString(), level: lvl, msg, args: args.length ? args : undefined };
      process.stdout.write(JSON.stringify(payload) + '\n');
      return;
    }
    const prefix = lvl === 'debug' ? '·' : lvl === 'info' ? '›' : lvl === 'warn' ? '!' : '×';
    const line = `${prefix} ${msg}`;
    const extra = args.length ? ' ' + args.map((a) => (typeof a === 'string' ? a : safeJson(a))).join(' ') : '';
    (lvl === 'error' ? process.stderr : process.stdout).write(line + extra + '\n');
  };
  return {
    debug: (m, ...a) => emit('debug', m, a),
    info: (m, ...a) => emit('info', m, a),
    warn: (m, ...a) => emit('warn', m, a),
    error: (m, ...a) => emit('error', m, a),
    table(rows) {
      if (!rows.length) return;
      const cols = Object.keys(rows[0]!);
      const widths = cols.map((c) => Math.min(Math.max(c.length, ...rows.map((r) => String(r[c] ?? '').length)), 42));
      const head = cols.map((c, i) => c.padEnd(widths[i]!)).join('  ');
      const sep = widths.map((w) => '-'.repeat(w)).join('  ');
      process.stdout.write(head + '\n' + sep + '\n');
      for (const r of rows) {
        process.stdout.write(cols.map((c, i) => truncate(String(r[c] ?? ''), widths[i]!).padEnd(widths[i]!)).join('  ') + '\n');
      }
    },
  };
}

function safeJson(v: unknown): string {
  try { return JSON.stringify(v); } catch { return String(v); }
}

function truncate(s: string, n: number): string {
  return s.length <= n ? s : s.slice(0, Math.max(0, n - 1)) + '…';
}
