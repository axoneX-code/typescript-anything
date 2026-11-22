import path from 'node:path';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * watch-snapshot-restore — `ta restore` captures and restores whole-file
 * snapshots under .ta/snapshots/: `--capture` copies tracked sources with a
 * sha256 manifest, `--id`/default restore verifies hashes after writing,
 * `--list` enumerates, and every action appends to the restore journal
 * (.ta/restore-journal.jsonl).
 */

const SNAPSHOT_FILES = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|json)$/;
const MAX_FILES = 400;

interface ManifestEntry { sha: string; bytes: number }
interface Manifest { version: number; createdAt: string; label: string; files: Record<string, ManifestEntry> }

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function walkTracked(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue: string[] = [root];
  while (queue.length > 0 && out.length < MAX_FILES) {
    const dir = queue.shift()!;
    let dirents;
    try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (out.length >= MAX_FILES) break;
      const abs = path.join(dir, d.name);
      if (d.isDirectory()) {
        if (['node_modules', '.git', '.ta', 'dist'].includes(d.name)) continue;
        queue.push(abs);
      } else if (SNAPSHOT_FILES.test(d.name)) {
        out.push(path.relative(root, abs).replaceAll('\\', '/'));
      }
    }
  }
  return out;
}

async function listSnapshots(snapsRoot: string): Promise<Array<{ id: string; files: number; createdAt: string }>> {
  let ids: string[];
  try { ids = await fsp.readdir(snapsRoot); } catch { return []; }
  const out: Array<{ id: string; files: number; createdAt: string }> = [];
  for (const id of ids.sort().reverse()) {
    try {
      const manifest = JSON.parse(await fsp.readFile(path.join(snapsRoot, id, 'manifest.json'), 'utf8')) as Manifest;
      out.push({ id, files: Object.keys(manifest.files ?? {}).length, createdAt: manifest.createdAt ?? 'unknown' });
    } catch { /* incomplete snapshot dir — skip */ }
  }
  return out;
}

async function journal(config: { artifactsDir: string }, line: Record<string, unknown>): Promise<void> {
  const file = path.join(config.artifactsDir, 'restore-journal.jsonl');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, JSON.stringify({ ts: new Date().toISOString(), ...line }) + '\n', 'utf8');
}

const restoreCommand: CommandSpec = {
  name: 'restore',
  summary: 'Capture (--capture), list (--list), verify (--verify) or restore (default / --id) file snapshots under .ta/snapshots/.',
  description:
    'Snapshots copy up to 400 tracked source/config files into .ta/snapshots/<ts>-<label>/ with a sha256 manifest. Restoring writes files back and verifies every hash; the journal (.ta/restore-journal.jsonl) records capture, restore and verify actions with counts.',
  usage: 'ta restore [--capture] [--label <name>] [--list] [--verify] [--id <snapshotId>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const root = ctx.config.root;
    const snapsRoot = path.join(ctx.config.artifactsDir, 'snapshots');
    const flag = (k: string): boolean => args.flags[k] === true || args.flags[k] === 'true';

    if (flag('list')) {
      const snaps = await listSnapshots(snapsRoot);
      if (snaps.length === 0) { ctx.log.info('restore: no snapshots yet — run `ta restore --capture [label]` first'); return 0; }
      ctx.log.table(snaps.map((s) => ({ id: s.id, files: String(s.files), createdAt: s.createdAt })));
      return 0;
    }

    if (flag('capture')) {
      const label = typeof args.flags.label === 'string' && args.flags.label ? args.flags.label.replace(/[^a-z0-9-]/gi, '-') : 'manual';
      const files = await walkTracked(root);
      const id = `${Date.now()}-${label}`;
      const snapDir = path.join(snapsRoot, id, 'files');
      const manifest: Manifest = { version: 1, createdAt: new Date().toISOString(), label, files: {} };
      let copied = 0;
      for (const rel of files) {
        try {
          const buf = await fsp.readFile(path.join(root, rel));
          await fsp.mkdir(path.join(snapDir, path.dirname(rel)), { recursive: true });
          await fsp.writeFile(path.join(snapDir, rel), buf);
          manifest.files[rel] = { sha: sha256(buf), bytes: buf.length };
          copied++;
        } catch { /* unreadable file skipped */ }
      }
      await fsp.mkdir(path.dirname(path.join(snapsRoot, id, 'manifest.json')), { recursive: true });
      await fsp.writeFile(path.join(snapsRoot, id, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
      await journal(ctx.config, { action: 'capture', id, files: copied });
      ctx.log.info(`restore: captured ${copied}/${files.length} file(s) into snapshot ${id}`);
      return 0;
    }

    const snaps = await listSnapshots(snapsRoot);
    if (snaps.length === 0) { ctx.log.error('restore: no snapshots found — run `ta restore --capture` first'); return 2; }
    const wantId = typeof args.flags.id === 'string' ? String(args.flags.id) : snaps[0]!.id;
    const chosen = snaps.find((s) => s.id === wantId);
    if (chosen === undefined) { ctx.log.error(`restore: unknown snapshot '${wantId}' — use --list`); return 2; }
    let manifest: Manifest;
    try { manifest = JSON.parse(await fsp.readFile(path.join(snapsRoot, chosen.id, 'manifest.json'), 'utf8')) as Manifest; } catch (err) {
      ctx.log.error(`restore: unreadable manifest for ${chosen.id}: ${String(err)}`);
      return 2;
    }

    if (flag('verify')) {
      let matching = 0;
      const drifted: string[] = [];
      for (const [rel, entry] of Object.entries(manifest.files)) {
        try {
          const sha = sha256(await fsp.readFile(path.join(root, rel)));
          if (sha === entry.sha) matching++; else drifted.push(rel);
        } catch { drifted.push(rel); }
      }
      await journal(ctx.config, { action: 'verify', id: chosen.id, matching, drifted: drifted.length });
      ctx.log.table([{ snapshot: chosen.id, matching: String(matching), drifted: String(drifted.length), total: String(Object.keys(manifest.files).length) }]);
      if (drifted.length > 0) {
        for (const d of drifted.slice(0, 10)) ctx.log.info(`restore: drifted ${d}`);
        return 1;
      }
      ctx.log.info(`restore: verified — ${matching} file(s) match snapshot ${chosen.id}`);
      return 0;
    }

    let restored = 0;
    let verified = 0;
    const missing: string[] = [];
    for (const [rel, entry] of Object.entries(manifest.files)) {
      const src = path.join(snapsRoot, chosen.id, 'files', rel);
      const dst = path.join(root, rel);
      try {
        const buf = await fsp.readFile(src);
        await fsp.mkdir(path.dirname(dst), { recursive: true });
        await fsp.writeFile(dst, buf);
        restored++;
        if (sha256(buf) === entry.sha) verified++; else missing.push(rel);
      } catch { missing.push(rel); }
    }
    await journal(ctx.config, { action: 'restore', id: chosen.id, restored, verified, missing: missing.length });
    ctx.log.table([{ snapshot: chosen.id, restored: String(restored), verified: String(verified), missing: String(missing.length) }]);
    if (missing.length > 0) {
      for (const m of missing.slice(0, 10)) ctx.log.error(`restore: could not restore+verify ${m}`);
      return 1;
    }
    ctx.log.info(`restore: snapshot ${chosen.id} restored — ${restored} file(s), all hashes verified`);
    return 0;
  },
};

const m: Module = {
  id: 'watch-snapshot-restore',
  name: 'Snapshot Restore',
  category: 'watch',
  description: 'Captures sha256-manifested snapshots of tracked sources and restores them with post-write hash verification and a journaled audit trail (ta restore --capture/--list/--verify/--id).',
  keywords: ['snapshot', 'restore', 'verify', 'journal', 'watch'],
  features: [
    { id: 'watch-snapshot-restore:snapshot-capture', name: 'Snapshot capture', description: '`ta restore --capture [label]` copies up to 400 tracked source/config files into .ta/snapshots/&lt;ts&gt;-&lt;label&gt;/ with a sha256 + size manifest.', kind: 'command' },
    { id: 'watch-snapshot-restore:restore', name: 'Restore', description: 'Default action restores the newest snapshot (or --id): files are copied back, directory tree recreated, and unreadable targets are reported.', kind: 'command' },
    { id: 'watch-snapshot-restore:verify', name: 'Verify', description: 'Every restore re-hashes written files against the manifest, and `ta restore --verify` audits the working tree against a snapshot (exit 1 on drift).', kind: 'check' },
    { id: 'watch-snapshot-restore:journal', name: 'Journal', description: 'Capture, restore and verify actions append timestamped JSONL records with file counts to .ta/restore-journal.jsonl for audit.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(restoreCommand); } catch (err) { ctx.log.warn(`watch-snapshot-restore: registration failed: ${String(err)}`); }
  },
};

export default m;
