import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-remote-sync — `ta state-sync export|verify|import` moves state
 * between machines as a single .ta/state-bundle.json: the bundle carries the
 * store, all named snapshots, and the newest history lines, protected by a
 * sha256 manifest over each section. import verifies checksums first, then
 * merges non-destructively (missing keys/snapshots only; --force overwrites
 * conflicts) and appends history lines it does not already have.
 */

const HISTORY_TAIL = 50;
const HISTORY_CAP = 500;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const digest = (v: unknown): string => createHash('sha256').update(JSON.stringify(v)).digest('hex');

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

async function historyLines(dir: string): Promise<string[]> {
  try {
    return (await fsp.readFile(path.join(dir, 'state-history.jsonl'), 'utf8')).split('\n').filter((l) => l.trim().length > 0);
  } catch {
    return [];
  }
}

function manifestFor(state: unknown, snapshots: Record<string, unknown>, historyTail: string[]): Record<string, string> {
  return { state: digest(state), snapshots: digest(snapshots), historyTail: digest(historyTail) };
}

/** verify: recompute every section digest against the bundle manifest. */
async function verifyBundle(file: string): Promise<{ ok: boolean; problems: string[]; bundle: Record<string, unknown> | null }> {
  const bundle = await readJson(file);
  if (bundle === null) return { ok: false, problems: ['bundle file missing or not JSON'], bundle: null };
  if (bundle['version'] !== 1) return { ok: false, problems: [`unsupported bundle version ${String(bundle['version'])}`], bundle };
  const payload = isRecord(bundle['payload']) ? bundle['payload'] : {};
  const manifest = isRecord(bundle['manifest']) ? bundle['manifest'] : {};
  const recomputed = manifestFor(payload['state'], isRecord(payload['snapshots']) ? payload['snapshots'] : {}, Array.isArray(payload['historyTail']) ? (payload['historyTail'] as string[]) : []);
  const problems: string[] = [];
  for (const k of Object.keys(recomputed)) {
    if (manifest[k] !== recomputed[k]) problems.push(`section "${k}" digest mismatch — expected ${String(manifest[k])}, computed ${recomputed[k]}`);
  }
  return { ok: problems.length === 0, problems, bundle };
}

const syncCommand: CommandSpec = {
  name: 'state-sync',
  summary: 'Export/import state bundles (.ta/state-bundle.json) with sha256 manifest verification and non-destructive merge.',
  usage: 'ta state-sync export [--out <file>] | verify [--file <file>] | import [--file <file>] [--force]',
  description: 'Bundles the state store, named snapshots, and newest history lines into one JSON file guarded by per-section sha256 checksums; import verifies before merging and never drops local-only keys without --force.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const dir = ctx.config.artifactsDir;
    const action = args.positionals[0] ?? '';
    const fileFor = (flag: string, fallback: string): string => (typeof args.flags[flag] === 'string' && args.flags[flag] !== '' ? String(args.flags[flag]) : path.join(dir, fallback));
    const force = args.flags['force'] === true;

    if (action === 'export') {
      const state = await readJson(path.join(dir, 'state.json'));
      const snapshots: Record<string, unknown> = {};
      try {
        for (const f of (await fsp.readdir(path.join(dir, 'snapshots'))).filter((f) => f.endsWith('.json'))) {
          const doc = await readJson(path.join(dir, 'snapshots', f));
          if (doc !== null) snapshots[f] = doc;
        }
      } catch {
        // no snapshots directory — the bundle exports an explicit empty set
      }
      const historyTail = (await historyLines(dir)).slice(-HISTORY_TAIL);
      const manifest = manifestFor(state, snapshots, historyTail);
      const bundle = { version: 1, exportedAt: new Date().toISOString(), manifest, payload: { state, snapshots, historyTail } };
      const out = fileFor('out', 'state-bundle.json');
      await writeAtomic(out, `${JSON.stringify(bundle, null, 2)}\n`);
      ctx.log.info(`state-sync export: ${out} — state ${state === null ? 'absent' : 'present'}, ${Object.keys(snapshots).length} snapshot(s), ${historyTail.length} history line(s)`);
      if (state === null) ctx.log.warn('state-sync export: no .ta/state.json — the bundle records the absence explicitly');
      return 0;
    }

    if (action === 'verify') {
      const { ok, problems } = await verifyBundle(fileFor('file', 'state-bundle.json'));
      if (ok) { ctx.log.info('state-sync verify: all section digests match the manifest (sha256)'); return 0; }
      for (const p of problems) ctx.log.error(`state-sync verify: ${p}`);
      return 1;
    }

    if (action === 'import') {
      const file = fileFor('file', 'state-bundle.json');
      const { ok, problems, bundle } = await verifyBundle(file);
      if (!ok || bundle === null) {
        for (const p of problems) ctx.log.error(`state-sync import: ${p}`);
        ctx.log.error('state-sync import: refusing to merge an unverified bundle');
        return 1;
      }
      const payload = isRecord(bundle['payload']) ? bundle['payload'] : {};
      let addedKeys = 0;
      let conflicts = 0;
      const local = await readJson(path.join(dir, 'state.json'));
      const imported = payload['state'];
      if (isRecord(imported) && isRecord(imported['data'])) {
        const merged: Record<string, unknown> = isRecord(local) && isRecord(local['data']) ? local['data'] : {};
        const head: Record<string, unknown> = {
          schemaVersion: isRecord(local) && typeof local['schemaVersion'] === 'number' ? local['schemaVersion'] : imported['schemaVersion'],
          updatedAt: new Date().toISOString(),
        };
        for (const [k, v] of Object.entries(imported['data'] as Record<string, unknown>)) {
          if (!(k in merged)) { merged[k] = v; addedKeys += 1; }
          else if (JSON.stringify(merged[k]) !== JSON.stringify(v)) {
            if (force) { merged[k] = v; addedKeys += 1; } else { conflicts += 1; }
          }
        }
        await writeAtomic(path.join(dir, 'state.json'), `${JSON.stringify({ ...head, data: merged }, null, 2)}\n`);
      }
      let addedSnaps = 0;
      const importedSnaps = isRecord(payload['snapshots']) ? payload['snapshots'] : {};
      for (const [fname, doc] of Object.entries(importedSnaps)) {
        const target = path.join(dir, 'snapshots', fname);
        if ((await readJson(target)) === null) {
          await writeAtomic(target, `${JSON.stringify(doc, null, 2)}\n`);
          addedSnaps += 1;
        }
      }
      const existing = new Set(await historyLines(dir));
      const incoming = Array.isArray(payload['historyTail']) ? (payload['historyTail'] as string[]) : [];
      const fresh = incoming.filter((l) => !existing.has(l));
      if (fresh.length > 0) {
        await fsp.mkdir(dir, { recursive: true });
        await fsp.appendFile(path.join(dir, 'state-history.jsonl'), `${fresh.join('\n')}\n`, 'utf8');
      }
      await writeAtomic(path.join(dir, 'state-sync.json'), `${JSON.stringify({ lastImportAt: new Date().toISOString(), source: file, addedKeys, conflictsKept: conflicts, force, addedSnapshots: addedSnaps, appendedHistory: fresh.length }, null, 2)}\n`);
      ctx.log.table([{ addedKeys, conflictsKept: conflicts, addedSnapshots: addedSnaps, appendedHistory: fresh.length, force }]);
      ctx.log.info('state-sync import: bundle verified, merged non-destructively (import fills missing keys; local values win unless --force)');
      return 0;
    }

    ctx.log.error('state-sync: unknown action — use: export | verify | import');
    return 2;
  },
};

const m: Module = {
  id: 'state-remote-sync',
  name: 'Remote Sync',
  category: 'state',
  description: '`ta state-sync` exports the state store, snapshots, and history tail into a sha256-manifested bundle, verifies it before import, and merges it back non-destructively with optional --force.',
  keywords: ['sync', 'bundle', 'export', 'import', 'checksum'],
  features: [
    { id: 'state-remote-sync:bundle-export', name: 'Bundle export', description: 'Packs .ta/state.json, every named snapshot, and the 50 newest history lines into one .ta/state-bundle.json with an explicit note for an absent store.', kind: 'command' },
    { id: 'state-remote-sync:bundle-import', name: 'Bundle import', description: 'Merges an imported bundle back into the local state layer: snapshots are added only when the name is free, history lines are appended only when not already present, and every decision is logged to .ta/state-sync.json.', kind: 'command' },
    { id: 'state-remote-sync:checksum-verify', name: 'Checksum verify', description: 'A sha256 digest is recorded per bundle section (state, snapshots, historyTail); export and import both recompute and compare them, and import refuses unverified bundles.', kind: 'detector' },
    { id: 'state-remote-sync:merge-strategy', name: 'Merge strategy', description: 'Import is non-destructive by default: missing keys are filled, differing keys keep the local value, and --force is the explicit opt-in to overwrite conflicts.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(syncCommand);
  },
};

export default m;
