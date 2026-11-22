import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-gc — `ta gc` enforces retention policies over .ta artifacts: rotated
 * case archives keep the newest N, named snapshots keep the newest N, the
 * operation history is trimmed to N lines, and stale top-level files older
 * than --keep-days are swept — while a protected list (state.json, lock,
 * migrations, checksums, overlays, bundles, rotation ledger) is never
 * touched. --dry-run plans the sweep without deleting anything.
 */

const PROTECTED = new Set([
  'state.json', 'state.lock', 'state-checksums.json', 'migrations.json',
  'state-env.json', 'state-bundle.json', 'state-sync.json', 'rotation.json',
]);
const ARCHIVE_RE = /^cases-\d{8}-\d{6}-[0-9a-f]{3}\.jsonl\.gz$/;

interface Action { action: 'delete' | 'trim'; target: string; reason: string }

function numFlag(flags: Record<string, string | boolean>, name: string, fallback: number): number {
  const v = flags[name];
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

/** Protected targets: the state layer itself plus in-flight atomic-write temp files. */
function isProtected(name: string): boolean {
  return PROTECTED.has(name) || name.startsWith('state-cache') || /\.tmp-\d+/.test(name);
}

const gcCommand: CommandSpec = {
  name: 'gc',
  summary: 'Retention sweep over .ta artifacts (archives, snapshots, history, stale files) with a protected list and --dry-run.',
  usage: 'ta gc [--dry-run] [--keep-archives N] [--keep-snapshots N] [--keep-history N] [--keep-days D]',
  description: 'Applies retention policies to the artifacts dir: newest-N archives and snapshots, history trim, and a stale-file sweep by age; protected state-layer files are skipped by name.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const dir = ctx.config.artifactsDir;
    const dryRun = args.flags['dry-run'] === true;
    const keepArchives = Math.max(0, numFlag(args.flags, 'keep-archives', 8));
    const keepSnapshots = Math.max(1, numFlag(args.flags, 'keep-snapshots', 10));
    const keepHistory = Math.max(1, numFlag(args.flags, 'keep-history', 500));
    const keepDays = Math.max(1, numFlag(args.flags, 'keep-days', 30));
    const actions: Action[] = [];

    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      ctx.log.info('gc: no .ta artifacts directory yet — nothing to collect');
      return 0;
    }

    // retention-policy: archives keep the newest keep-archives
    const archives = names.filter((n) => ARCHIVE_RE.test(n)).sort();
    for (const gone of archives.slice(0, Math.max(0, archives.length - keepArchives))) {
      actions.push({ action: 'delete', target: path.join(dir, gone), reason: `archive retention: keep newest ${keepArchives}` });
    }

    // retention-policy: snapshots keep the newest keep-snapshots (by mtime)
    const snapDir = path.join(dir, 'snapshots');
    let snaps: string[] = [];
    try {
      snaps = (await fsp.readdir(snapDir)).filter((n) => n.endsWith('.json'));
    } catch {
      // no snapshots directory — nothing to prune
    }
    const stamped = await Promise.all(snaps.map(async (n) => {
      const st = await fsp.stat(path.join(snapDir, n)).catch(() => null);
      return { n, mtime: st ? st.mtimeMs : 0 };
    }));
    stamped.sort((a, b) => b.mtime - a.mtime);
    for (const { n } of stamped.slice(keepSnapshots)) {
      actions.push({ action: 'delete', target: path.join(snapDir, n), reason: `snapshot retention: keep newest ${keepSnapshots}` });
    }

    // trim: operation history keeps the newest keep-history lines
    const historyFile = path.join(dir, 'state-history.jsonl');
    try {
      const lines = (await fsp.readFile(historyFile, 'utf8')).split('\n').filter((l) => l.trim().length > 0);
      if (lines.length > keepHistory) {
        actions.push({ action: 'trim', target: historyFile, reason: `history trim: ${lines.length} -> ${keepHistory} lines` });
      }
    } catch {
      // no history log — nothing to trim
    }

    // sweep: stale top-level files older than keep-days, never protected ones
    const staleMs = keepDays * 24 * 3_600_000;
    for (const n of names) {
      if (isProtected(n) || ARCHIVE_RE.test(n) || n === 'snapshots' || n === 'state-history.jsonl') continue;
      const st = await fsp.stat(path.join(dir, n)).catch(() => null);
      if (st === null || !st.isFile()) continue;
      if (Date.now() - st.mtimeMs > staleMs) {
        actions.push({ action: 'delete', target: path.join(dir, n), reason: `stale: untouched for ${keepDays}+ day(s)` });
      }
    }

    if (actions.length === 0) {
      ctx.log.info('gc: nothing to collect — all retention policies are already satisfied');
      return 0;
    }

    for (const a of actions) {
      if (dryRun) {
        ctx.log.info(`gc [dry-run]: would ${a.action} ${path.basename(a.target)} (${a.reason})`);
        continue;
      }
      if (a.action === 'delete') {
        await fsp.rm(a.target, { force: true }).catch(() => undefined);
      } else {
        const lines = (await fsp.readFile(a.target, 'utf8')).split('\n').filter((l) => l.trim().length > 0);
        const tmp = `${a.target}.tmp-${process.pid}`;
        await fsp.writeFile(tmp, `${lines.slice(-keepHistory).join('\n')}\n`, 'utf8');
        await fsp.rename(tmp, a.target);
      }
      ctx.log.info(`gc: ${a.action} ${path.basename(a.target)} (${a.reason})`);
    }
    const protectedSkipped = names.filter((n) => PROTECTED.has(n));
    ctx.log.table([{ planned: actions.length, executed: dryRun ? 0 : actions.length, dryRun, protectedFiles: protectedSkipped.length }]);
    ctx.log.info(`gc: protected list enforced — ${protectedSkipped.length} state-layer file(s) never collected (${[...PROTECTED].slice(0, 4).join(', ')}…)`);
    return 0;
  },
};

const m: Module = {
  id: 'state-gc',
  name: 'State GC',
  category: 'state',
  description: '`ta gc` sweeps .ta artifacts under retention policies (newest-N archives and snapshots, history trim, stale-by-age files) with a protected state-layer allowlist and --dry-run planning.',
  keywords: ['gc', 'retention', 'sweep', 'cleanup', 'dry-run'],
  features: [
    { id: 'state-gc:policy', name: 'Retention policy', description: 'Policies come from flags with defaults: newest 8 case archives, newest 10 snapshots, 500 history lines, 30-day staleness — each independently overridable.', kind: 'policy' },
    { id: 'state-gc:sweep', name: 'Sweep', description: 'Executes the planned deletions and the history trim (atomic rewrite keeping the newest lines), reporting every action it took.', kind: 'command' },
    { id: 'state-gc:dry-run', name: 'Dry-run', description: '--dry-run prints the full plan (delete/trim per target with its reason) and executes nothing, for safe preview before collecting.', kind: 'utility' },
    { id: 'state-gc:protected', name: 'Protected list', description: 'state.json, the lockfile, migrations/checksums/overlay/bundle/sync ledgers and rotation.json are skipped by name no matter their age, plus anything mid-write (tmp files).', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(gcCommand);
  },
};

export default m;
