import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * kill-rollback-store — `ta rollback` snapshots the files a swap is about to
 * touch (from --files or the port manifest) under .ta/rollback/<stamp>/,
 * restores them with one command, verifies the restore against recorded
 * sha256 hashes, and keeps a notify event trail in each snapshot's meta.json.
 */

interface SnapFile { path: string; sha256: string; bytes: number; }
interface SnapEvent { ts: string; event: 'snapshot' | 'revert' | 'verify'; detail: string; }
interface SnapMeta { version: number; label: string; createdAt: string; reason: string; files: SnapFile[]; events: SnapEvent[]; }

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await fsp.readFile(file)).digest('hex');
}

function safeRel(ctx: CliContext, rel: string): string | null {
  const abs = path.resolve(ctx.config.root, rel);
  const base = path.resolve(ctx.config.root);
  return abs === base || !abs.startsWith(base + path.sep) ? null : abs;
}

function rollbackDir(ctx: CliContext): string {
  return path.join(ctx.config.artifactsDir, 'rollback');
}

async function readMeta(dir: string): Promise<SnapMeta | null> {
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(dir, 'meta.json'), 'utf8')) as Partial<SnapMeta>;
    if (!Array.isArray(meta.files)) return null;
    return { version: 1, label: typeof meta.label === 'string' ? meta.label : path.basename(dir), createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : new Date().toISOString(), reason: typeof meta.reason === 'string' ? meta.reason : '(no reason given)', files: meta.files, events: Array.isArray(meta.events) ? meta.events : [] };
  } catch {
    return null;
  }
}

async function writeMeta(dir: string, meta: SnapMeta): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
}

async function findSnapshotDir(ctx: CliContext, stamp: string): Promise<string | null> {
  let entries: string[] = [];
  try {
    entries = (await fsp.readdir(rollbackDir(ctx), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return null;
  }
  const exact = entries.find((e) => e === stamp);
  if (exact !== undefined) return path.join(rollbackDir(ctx), exact);
  const prefixed = entries.filter((e) => e.startsWith(`${stamp}-`));
  return prefixed.length > 0 ? path.join(rollbackDir(ctx), prefixed[prefixed.length - 1]) : null;
}

async function targetFiles(ctx: CliContext, flags: Record<string, string | boolean>): Promise<string[] | null> {
  const listed = (flagString(flags, 'files') ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
  if (listed.length > 0) return listed;
  try {
    const manifest = JSON.parse(await fsp.readFile(path.join(ctx.config.artifactsDir, 'port-manifest.json'), 'utf8')) as { files?: Array<{ src?: string }> };
    const srcs = Array.isArray(manifest.files) ? manifest.files.map((f) => (typeof f.src === 'string' ? f.src : '')).filter((s) => s !== '') : [];
    if (srcs.length > 0) return srcs;
  } catch { /* no manifest — caller reports the error */ }
  return null;
}

const rollbackCommand: CommandSpec = {
  name: 'rollback',
  summary: 'Pre-swap snapshots with one-command revert: snapshot files (from --files or the port manifest), restore, verify hashes, and list.',
  usage: 'ta rollback snapshot <label> [--files a.js,b.js] [--reason R] | ta rollback revert <stamp> | ta rollback verify <stamp> | ta rollback list',
  description: 'Snapshots live under .ta/rollback/<stamp>/ with per-file sha256 hashes in meta.json; revert restores them, verify re-hashes the working tree, and every operation appends to the notify event trail.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const pos = args.positionals;
      const sub = pos.length > 0 ? String(pos[0]) : '';
      const arg = pos.length > 1 ? String(pos[1]) : '';

      if (sub === 'list') {
        let entries: string[] = [];
        try { entries = (await fsp.readdir(rollbackDir(ctx), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { /* .ta/rollback/ absent */ }
        if (entries.length === 0) { ctx.log.info('rollback: no snapshots yet'); return 0; }
        const rows = [];
        for (const e of entries) {
          const meta = await readMeta(path.join(rollbackDir(ctx), e));
          rows.push({ stamp: e, files: String(meta?.files.length ?? 0), createdAt: meta?.createdAt ?? '?', events: String(meta?.events.length ?? 0), last: meta?.events[meta.events.length - 1]?.event ?? 'snapshot' });
        }
        ctx.log.table(rows);
        return 0;
      }

      if (sub === 'snapshot') {
        if (!arg) { ctx.log.error('rollback: snapshot needs a label (e.g. `ta rollback snapshot pre-swap`)'); return 2; }
        const files = await targetFiles(ctx, args.flags);
        if (files === null) { ctx.log.error('rollback: no --files list and no .ta/port-manifest.json — pass --files src/a.js,src/b.js'); return 2; }
        const stamp = `${arg}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
        const dir = path.join(rollbackDir(ctx), stamp);
        const reason = flagString(args.flags, 'reason') ?? '(no reason given)';
        const recorded: SnapFile[] = [];
        for (const rel of files) {
          const abs = safeRel(ctx, rel);
          if (abs === null) { ctx.log.warn(`rollback: skipping '${rel}' — escapes project root`); continue; }
          try {
            const buf = await fsp.readFile(abs);
            const dest = path.join(dir, rel);
            await fsp.mkdir(path.dirname(dest), { recursive: true });
            await fsp.writeFile(dest, buf);
            recorded.push({ path: rel, sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.byteLength });
          } catch (err) {
            ctx.log.warn(`rollback: cannot snapshot '${rel}': ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (recorded.length === 0) { ctx.log.error('rollback: nothing snapshotted — refusing to create an empty snapshot'); return 2; }
        const meta: SnapMeta = { version: 1, label: arg, createdAt: new Date().toISOString(), reason, files: recorded, events: [{ ts: new Date().toISOString(), event: 'snapshot', detail: `${recorded.length} files, reason: ${reason}` }] };
        await writeMeta(dir, meta);
        ctx.log.table(recorded.map((f) => ({ file: f.path, bytes: String(f.bytes), sha256: f.sha256.slice(0, 12) + '…' })));
        ctx.log.info(`rollback: notify — snapshot '${stamp}' of ${recorded.length} files (${reason})`);
        return 0;
      }

      if (sub === 'revert' || sub === 'verify') {
        if (!arg) { ctx.log.error(`rollback: ${sub} needs a stamp (see \`ta rollback list\`)`); return 2; }
        const dir = await findSnapshotDir(ctx, arg);
        const meta = dir !== null ? await readMeta(dir) : null;
        if (dir === null || meta === null) { ctx.log.error(`rollback: no readable snapshot matches '${arg}'`); return 2; }
        if (sub === 'revert') {
          let restored = 0;
          for (const f of meta.files) {
            const abs = safeRel(ctx, f.path);
            if (abs === null) { ctx.log.warn(`rollback: skipping '${f.path}' — escapes project root`); continue; }
            try {
              await fsp.mkdir(path.dirname(abs), { recursive: true });
              await fsp.copyFile(path.join(dir, f.path), abs);
              restored++;
            } catch (err) {
              ctx.log.error(`rollback: cannot restore '${f.path}': ${err instanceof Error ? err.message : String(err)}`);
            }
          }
          meta.events.push({ ts: new Date().toISOString(), event: 'revert', detail: `${restored}/${meta.files.length} files restored` });
          await writeMeta(dir, meta);
          ctx.log.info(`rollback: notify — reverted '${path.basename(dir)}' (${restored}/${meta.files.length} files) — verify with \`ta rollback verify ${path.basename(dir)}\``);
          return restored === meta.files.length ? 0 : 1;
        }
        let drift = 0;
        for (const f of meta.files) {
          const abs = safeRel(ctx, f.path);
          let ok = false;
          try { ok = abs !== null && (await sha256(abs)) === f.sha256; } catch { ok = false; }
          if (!ok) { drift++; ctx.log.warn(`rollback: drift — '${f.path}' hash differs from snapshot (expected ${f.sha256.slice(0, 12)}…)`); }
        }
        meta.events.push({ ts: new Date().toISOString(), event: 'verify', detail: drift === 0 ? 'all files match snapshot hashes' : `${drift} file(s) drifted` });
        await writeMeta(dir, meta);
        if (drift === 0) { ctx.log.info(`rollback: notify — verified '${path.basename(dir)}' — all ${meta.files.length} files match the snapshot hashes`); return 0; }
        ctx.log.error(`rollback: notify — verify FAILED for '${path.basename(dir)}' — ${drift}/${meta.files.length} files drifted`);
        return 1;
      }

      ctx.log.error(`rollback: unknown subcommand '${sub}' — ${rollbackCommand.usage ?? ''}`);
      return 2;
    } catch (err) {
      ctx.log.error(`kill-rollback-store failed: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'kill-rollback-store',
  name: 'Rollback Store',
  category: 'kill',
  description: '`ta rollback` snapshots the files a swap is about to touch into .ta/rollback/<stamp>/ with sha256 hashes, restores them with one command, verifies the restore afterwards, and notifies through a per-snapshot event trail.',
  keywords: ['rollback', 'snapshot', 'revert', 'verify', 'kill', 'swap'],
  features: [
    { id: 'kill-rollback-store:swap-snapshot', name: 'Swap snapshot', description: 'Captures pre-swap copies of the file set (explicit --files or every src in .ta/port-manifest.json) with path-escape protection, recording size and sha256 per file.', kind: 'command' },
    { id: 'kill-rollback-store:one-command-revert', name: 'One-command revert', description: '`ta rollback revert <stamp>` restores every snapshotted file in one shot and reports per-file failures instead of stopping at the first.', kind: 'command' },
    { id: 'kill-rollback-store:verify-after', name: 'Verify after', description: '`ta rollback verify <stamp>` re-hashes the working tree against the recorded snapshot hashes and fails loudly on any drift.', kind: 'command' },
    { id: 'kill-rollback-store:notify-trail', name: 'Notify trail', description: 'Every snapshot, revert, and verify appends a timestamped event to the snapshot\'s meta.json and logs a notify line, so rollback history is auditable per snapshot.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(rollbackCommand);
    } catch (err) {
      ctx.log.warn(`kill-rollback-store registration failed: ${String(err)}`);
    }
  },
};

export default m;
