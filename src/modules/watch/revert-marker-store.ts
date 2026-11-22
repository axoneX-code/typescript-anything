import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { nowIso, readJson, writeJson } from '../../util.js';

/**
 * revert-marker-store — the revert journal. A port:after hook reads
 * .ta/port-manifest.json and appends {ts, files, transforms} to
 * .ta/revert-log.json (bounded to the last 100 entries); `ta revert-log`
 * prints the history table, and --selftest proves the 100 bound.
 */

export interface RevertEntry {
  ts: string;
  files: Array<{ src: string; out: string }>;
  transforms: string[];
  ported: number;
}

/** Append one entry, keeping only the newest `limit` (default 100). Returns the stored length. */
export async function appendBounded(logFile: string, entry: RevertEntry, limit = 100): Promise<number> {
  const existing: unknown = await readJson(logFile);
  const rows = Array.isArray(existing) ? (existing as RevertEntry[]) : [];
  const bounded = [...rows, entry].slice(-Math.max(1, limit));
  await writeJson(logFile, bounded);
  return bounded.length;
}

async function manifestEntry(artifactsDir: string, payload: unknown): Promise<RevertEntry> {
  const manifest = await readJson(path.join(artifactsDir, 'port-manifest.json'));
  const rawFiles: unknown = manifest && typeof manifest === 'object' ? manifest['files'] : null;
  const rawT: unknown = manifest && typeof manifest === 'object' ? manifest['transforms'] : null;
  const p = (payload ?? {}) as { files?: unknown };
  const files = Array.isArray(rawFiles)
    ? (rawFiles as Array<{ src?: unknown; out?: unknown }>).map((f) => ({ src: String(f?.src ?? ''), out: String(f?.out ?? '') }))
    : [];
  return {
    ts: nowIso(),
    files,
    transforms: Array.isArray(rawT) ? (rawT as unknown[]).map(String) : [],
    ported: typeof p.files === 'number' ? p.files : files.length,
  };
}

const revertLogCommand: CommandSpec = {
  name: 'revert-log',
  summary: 'Print the port history table from .ta/revert-log.json (bounded to the last 100 ports); --selftest proves the bound.',
  usage: 'ta revert-log [--selftest]',
  run: async (args, ctx: CliContext) => {
    const logFile = path.join(ctx.config.artifactsDir, 'revert-log.json');

    if (args.flags.selftest === true) {
      const tmp = path.join(ctx.config.artifactsDir, 'revert-log-selftest.json');
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      let len = 0;
      for (let i = 0; i < 105; i++) {
        len = await appendBounded(tmp, { ts: `selftest-${i}`, files: [], transforms: [], ported: 0 }, 100);
      }
      const rows: unknown = await readJson(tmp);
      const finalLen = Array.isArray(rows) ? rows.length : -1;
      const first = Array.isArray(rows) && rows.length > 0 ? String((rows[0] as RevertEntry).ts) : '(none)';
      await fsp.rm(tmp, { force: true }).catch(() => undefined);
      if (len !== 100 || finalLen !== 100 || first !== 'selftest-5') {
        ctx.log.error(`bounded-100 self-test failed: len=${len}, file=${finalLen}, oldest='${first}' (expected selftest-5)`);
        return 1;
      }
      ctx.log.info('bounded-100 self-test passed: 105 appends → log capped at 100, oldest dropped first');
      return 0;
    }

    const rows: unknown = await readJson(logFile);
    const entries = Array.isArray(rows) ? (rows as RevertEntry[]) : [];
    if (entries.length === 0) {
      ctx.log.error(`no ${logFile} — run \`ta port\` first (the port:after hook journals every port)`);
      return 2;
    }
    ctx.log.table(entries.slice(-20).reverse().map((e, i) => ({
      entry: String(entries.length - i),
      ts: e.ts,
      files: String(Array.isArray(e.files) ? e.files.length : 0),
      transforms: String(Array.isArray(e.transforms) ? e.transforms.length : 0),
    })));
    ctx.log.info(`revert history: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} (bounded at 100), newest first — undo with \`ta undo\``);
    return 0;
  },
};

const m: Module = {
  id: 'revert-marker-store',
  name: 'Revert Journal',
  category: 'watch',
  description: 'A port:after hook appends {ts, files, transforms} from .ta/port-manifest.json to a .ta/revert-log.json bounded at 100 entries, printed as a history table by `ta revert-log`.',
  keywords: ['revert', 'journal', 'history', 'manifest', 'undo'],
  features: [
    { id: 'revert-marker-store:log-append', name: 'Log append', description: 'After every port, the hook reads .ta/port-manifest.json and appends its files and transforms to .ta/revert-log.json.', kind: 'hook' },
    { id: 'revert-marker-store:bounded-100', name: 'Bounded at 100', description: 'The journal keeps only the newest 100 entries (oldest dropped first); --selftest appends 105 entries and asserts the cap and the survivor.', kind: 'hook' },
    { id: 'revert-marker-store:history-table', name: 'History table', description: '`ta revert-log` prints the last 20 ports newest-first with timestamp, file count, and transform count.', kind: 'command' },
    { id: 'revert-marker-store:entry-count', name: 'Entry count', description: 'The command reports the total journal size and exits 2 with a clear message when no port has been journaled yet.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(revertLogCommand);
    ctx.on('port:after', async (payload) => {
      try {
        const entry = await manifestEntry(ctx.config.artifactsDir, payload);
        const len = await appendBounded(path.join(ctx.config.artifactsDir, 'revert-log.json'), entry, 100);
        ctx.log.info(`revert-log: journaled port of ${entry.ported} file(s) (${len}/100) — undo with \`ta undo\``);
      } catch { /* journaling must never break the port pipeline */ }
    });
  },
};

export default m;
