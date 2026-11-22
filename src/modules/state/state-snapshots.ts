import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-snapshots — `ta snapshot save|list|restore|diff` manages named
 * snapshots of .ta/state.json under .ta/snapshots/<name>.json: saving copies
 * the live store (refusing to clobber an existing name without --force),
 * restoring writes the snapshot back atomically, and diff walks both JSON
 * trees to list added/removed/changed paths.
 */

interface DiffRow { path: string; status: 'added' | 'removed' | 'changed' }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stateFile(ctx: CliContext): string {
  return path.join(ctx.config.artifactsDir, 'state.json');
}

function snapDir(ctx: CliContext): string {
  return path.join(ctx.config.artifactsDir, 'snapshots');
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeAtomic(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}

/** Structural diff of current vs snapshot: added = only in current, removed = only in snapshot. */
function walk(cur: unknown, snap: unknown, prefix: string, out: DiffRow[], limit: number): void {
  if (out.length >= limit) return;
  if (isRecord(cur) && isRecord(snap)) {
    for (const k of new Set([...Object.keys(cur), ...Object.keys(snap)])) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (!(k in snap)) out.push({ path: p, status: 'added' });
      else if (!(k in cur)) out.push({ path: p, status: 'removed' });
      else walk(cur[k], snap[k], p, out, limit);
    }
    return;
  }
  if (JSON.stringify(cur) !== JSON.stringify(snap)) {
    out.push({ path: prefix || '(root)', status: 'changed' });
  }
}

const snapshotCommand: CommandSpec = {
  name: 'snapshot',
  summary: 'Named .ta/state.json snapshots: save (refuse overwrite without --force), list, atomic restore, and structural diff.',
  usage: 'ta snapshot save <name> [--force] | list | restore <name> | diff <name>',
  description: 'Copies the live store into .ta/snapshots/<name>.json, lists saved snapshots with timestamps and sizes, restores them with an atomic rename, and diffs current vs snapshot paths.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const action = args.positionals[0] ?? '';
    const name = args.positionals[1] ?? '';
    const force = args.flags['force'] === true;

    if (action === 'save') {
      if (!/^[A-Za-z0-9_-]+$/.test(name)) { ctx.log.error('snapshot save: usage — ta snapshot save <name>'); return 2; }
      const live = await readJson(stateFile(ctx));
      if (live === null) { ctx.log.error('snapshot save: no .ta/state.json to snapshot — run: ta state set <key> <json>'); return 2; }
      const target = path.join(snapDir(ctx), `${name}.json`);
      if ((await readJson(target)) !== null && !force) { ctx.log.error(`snapshot save: "${name}" already exists — pass --force to overwrite`); return 2; }
      const doc = { name, createdAt: new Date().toISOString(), schemaVersion: live['schemaVersion'], state: live };
      await writeAtomic(target, `${JSON.stringify(doc, null, 2)}\n`);
      ctx.log.info(`snapshot save: "${name}" captured (${Object.keys(live).length} top-level keys)`);
      return 0;
    }

    if (action === 'list') {
      let files: string[] = [];
      try {
        files = (await fsp.readdir(snapDir(ctx))).filter((f) => f.endsWith('.json'));
      } catch {
        // no snapshots directory yet — the table below documents the empty set
      }
      if (files.length === 0) { ctx.log.info('snapshot list: no snapshots yet — run: ta snapshot save <name>'); return 0; }
      const rows: Record<string, unknown>[] = [];
      for (const f of files) {
        const doc = await readJson(path.join(snapDir(ctx), f));
        const st = await fsp.stat(path.join(snapDir(ctx), f)).catch(() => null);
        rows.push({ name: f.replace(/\.json$/, ''), createdAt: doc?.['createdAt'] ?? '?', bytes: st ? st.size : 0 });
      }
      ctx.log.table(rows);
      return 0;
    }

    if (action === 'restore') {
      const doc = await readJson(path.join(snapDir(ctx), `${name}.json`));
      if (doc === null || !isRecord(doc['state'])) { ctx.log.error(`snapshot restore: "${name}" not found under .ta/snapshots`); return 1; }
      await writeAtomic(stateFile(ctx), `${JSON.stringify(doc['state'], null, 2)}\n`);
      ctx.log.info(`snapshot restore: "${name}" written back over .ta/state.json (atomic rename, captured ${String(doc['createdAt'])})`);
      return 0;
    }

    if (action === 'diff') {
      const doc = await readJson(path.join(snapDir(ctx), `${name}.json`));
      if (doc === null || !isRecord(doc['state'])) { ctx.log.error(`snapshot diff: "${name}" not found under .ta/snapshots`); return 1; }
      const cur = (await readJson(stateFile(ctx)) ?? {}) as unknown;
      const rows: DiffRow[] = [];
      walk(cur, doc['state'], '', rows, 50);
      if (rows.length === 0) { ctx.log.info(`snapshot diff: "${name}" — current state matches the snapshot exactly`); return 0; }
      ctx.log.table(rows.map((r) => ({ path: r.path, status: r.status })));
      ctx.log.info(`snapshot diff: "${name}" — ${rows.length} differing path(s) (added = only in current, removed = only in snapshot)`);
      return 0;
    }

    ctx.log.error('snapshot: unknown action — use: save <name> | list | restore <name> | diff <name>');
    return 2;
  },
};

const m: Module = {
  id: 'state-snapshots',
  name: 'Snapshots',
  category: 'state',
  description: '`ta snapshot` saves, lists, restores, and diffs named copies of .ta/state.json under .ta/snapshots, with overwrite protection and atomic restores.',
  keywords: ['snapshot', 'restore', 'backup', 'diff', 'state'],
  features: [
    { id: 'state-snapshots:save', name: 'Save', description: 'Captures the live store into .ta/snapshots/<name>.json with name validation, capture timestamp, and schemaVersion metadata; existing names refuse to be overwritten without --force.', kind: 'command' },
    { id: 'state-snapshots:list', name: 'List', description: 'Lists every saved snapshot with its capture time and on-disk size as a summary table; an empty snapshots dir is reported explicitly.', kind: 'report' },
    { id: 'state-snapshots:restore', name: 'Restore', description: 'Writes a snapshot\'s captured state back over .ta/state.json through the same temp-file + rename atomic write used by the store.', kind: 'command' },
    { id: 'state-snapshots:diff', name: 'Diff', description: 'Recursively walks current vs snapshot JSON to report added, removed, and changed paths (capped at 50 rows), relative to the snapshot baseline.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerCommand(snapshotCommand);
  },
};

export default m;
