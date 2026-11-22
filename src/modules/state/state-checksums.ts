import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * state-checksums — integrity ledger for the state layer: a gate check
 * computes sha256 over .ta/state.json, .ta/migrations.json, and every
 * .ta/snapshots/*.json, records them in a .ta/state-checksums.json
 * manifest, verifies recorded digests on later runs (adopting genuinely
 * new artifacts once everything matches), and emits a repair hint for every
 * mismatch.
 */

interface Manifest { files: Record<string, { sha256: string; bytes: number }> }

function manifestPath(dir: string): string {
  return path.join(dir, 'state-checksums.json');
}

async function targets(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const name of ['state.json', 'migrations.json']) {
    const f = path.join(dir, name);
    if (await fsp.stat(f).then((s) => s.isFile()).catch(() => false)) out.push(f);
  }
  try {
    for (const n of (await fsp.readdir(path.join(dir, 'snapshots')))) {
      if (n.endsWith('.json')) out.push(path.join(dir, 'snapshots', n));
    }
  } catch {
    // no snapshots directory — the manifest simply covers the files that exist
  }
  return out;
}

async function sha256File(file: string): Promise<{ sha256: string; bytes: number } | null> {
  try {
    const buf = await fsp.readFile(file);
    return { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
  } catch {
    return null;
  }
}

async function readManifest(file: string): Promise<Manifest | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
    const files = raw['files'] && typeof raw['files'] === 'object' ? (raw['files'] as Manifest['files']) : {};
    return { files };
  } catch {
    return null;
  }
}

async function writeManifest(dir: string, manifest: Manifest): Promise<void> {
  const file = manifestPath(dir);
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, `${JSON.stringify({ algo: 'sha256', generatedAt: new Date().toISOString(), files: manifest.files }, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, file);
}

const checksumsCheck: GateCheck = {
  id: 'state-checksums:integrity',
  name: 'State integrity checksums',
  severity: 'error',
  description: 'Records and verifies sha256 checksums for the state layer (.ta/state.json, migrations.json, snapshots/*); mismatches fail with repair hints.',
  async run(gctx: GateContext): Promise<CheckResult> {
    const id = 'state-checksums:integrity';
    try {
      const dir = gctx.config.artifactsDir;
      const files = await targets(dir);
      if (files.length === 0) {
        return { check: id, status: 'skip', severity: 'error', summary: 'no state artifacts to checksum yet — baseline deferred', details: ['run ta state set (or ta snapshot save) to create checksummable artifacts'] };
      }
      const rel = (f: string): string => path.relative(dir, f);

      const existing = await readManifest(manifestPath(dir));
      if (existing === null || Object.keys(existing.files).length === 0) {
        const manifest: Manifest = { files: {} };
        for (const f of files) {
          const h = await sha256File(f);
          if (h) manifest.files[rel(f)] = h;
        }
        await writeManifest(dir, manifest);
        return {
          check: id,
          status: 'pass',
          severity: 'error',
          summary: `baseline recorded: ${Object.keys(manifest.files).length} state artifact(s) sha256-hashed into .ta/state-checksums.json`,
          details: Object.keys(manifest.files).map((k) => `${k}: ${String(manifest.files[k]?.sha256.slice(0, 16))}…`),
        };
      }

      const problems: string[] = [];
      let matched = 0;
      const fresh: Manifest = { files: {} };
      for (const f of files) {
        const h = await sha256File(f);
        const key = rel(f);
        if (h === null) continue;
        fresh.files[key] = h;
        const recorded = existing.files[key];
        if (recorded === undefined) {
          problems.push(`unrecorded artifact ${key} — adopted into the manifest on the next clean pass`);
        } else if (recorded.sha256 !== h.sha256 || recorded.bytes !== h.bytes) {
          problems.push(`${key} failed integrity: recorded ${recorded.sha256.slice(0, 12)}…, computed ${h.sha256.slice(0, 12)}… — repair hint: restore it via ta snapshot restore or re-baseline by deleting .ta/state-checksums.json`);
        } else {
          matched += 1;
        }
      }
      for (const key of Object.keys(existing.files)) {
        if (!(key in fresh.files)) {
          problems.push(`${key} from the manifest is gone — repair hint: re-create it (ta snapshot save / ta migrate) or re-baseline by deleting .ta/state-checksums.json`);
        }
      }
      if (problems.length === 0) {
        await writeManifest(dir, fresh);
        return { check: id, status: 'pass', severity: 'error', summary: `state integrity verified: ${matched} artifact(s) match the sha256 manifest`, details: [...Object.keys(fresh.files).map((k) => `${k}: ok (${String(fresh.files[k]?.bytes)}B)`), `manifest refreshed, adopting any new artifacts (${Object.keys(fresh.files).length} total)`] };
      }
      return { check: id, status: 'fail', severity: 'error', summary: `state integrity failed: ${problems.length} problem(s) across ${files.length} artifact(s)`, details: problems };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'state-checksums',
  name: 'Checksums',
  category: 'state',
  description: 'A gate check that records and verifies sha256 checksums for the state layer (state.json, migrations.json, snapshots) with byte sizes, adopting new artifacts and failing with repair hints on drift.',
  keywords: ['checksum', 'sha256', 'integrity', 'manifest', 'verify'],
  features: [
    { id: 'state-checksums:sha256', name: 'sha256 hashing', description: 'Every covered artifact is hashed with node:crypto sha256 and measured in bytes; the digest and size are stored together in the manifest.', kind: 'utility' },
    { id: 'state-checksums:verify', name: 'Verify', description: 'Later runs recompute digests and byte sizes and compare them against the recorded manifest; any drift fails the check with the expected vs computed prefix.', kind: 'check' },
    { id: 'state-checksums:repair-hint', name: 'Repair hint', description: 'Every mismatch or missing artifact produces an actionable hint — restore from a snapshot, re-create via ta migrate/snapshot save, or re-baseline by deleting the manifest.', kind: 'detector' },
    { id: 'state-checksums:manifest', name: 'Manifest', description: '.ta/state-checksums.json records {algo, generatedAt, files:{relPath → {sha256, bytes}}} atomically, and adopts new artifacts whenever a full pass verifies clean.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(checksumsCheck);
  },
};

export default m;
