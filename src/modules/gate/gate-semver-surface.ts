import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Named export declarations used to derive the API surface. */
const EXPORT_RE = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;

interface ManifestEntry {
  out: string;
}

function manifestOutFiles(ctx: GateContext): ManifestEntry[] | null {
  const man = ctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const out: ManifestEntry[] = [];
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.out === 'string') out.push({ out: r.out });
  }
  return out;
}

/** Snapshot units: 'file#export' strings, sorted — the comparable API surface. */
function currentSurface(gctx: GateContext): string[] | null {
  const entries = manifestOutFiles(gctx);
  if (entries === null || entries.length === 0) return null;
  const units = new Set<string>();
  for (const e of entries) {
    const text = gctx.readFileText(e.out);
    if (text === null) continue;
    EXPORT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EXPORT_RE.exec(text)) !== null) {
      units.add(`${e.out}#${m[1] ?? ''}`);
    }
  }
  return [...units].sort();
}

interface Snapshot {
  units: string[];
  createdAt: string | null;
}

function snapshotPath(gctx: GateContext): string {
  return path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'api-snapshot.json');
}

function readSnapshot(gctx: GateContext): { exists: boolean; snap: Snapshot | null } {
  try {
    const text = readFileSync(snapshotPath(gctx), 'utf8');
    const v: unknown = JSON.parse(text);
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      const r = v as Record<string, unknown>;
      if (Array.isArray(r.units)) {
        return {
          exists: true,
          snap: {
            units: r.units.filter((u): u is string => typeof u === 'string'),
            createdAt: typeof r.createdAt === 'string' ? r.createdAt : null,
          },
        };
      }
    }
    return { exists: true, snap: null };
  } catch {
    return { exists: false, snap: null };
  }
}

function writeSnapshot(gctx: GateContext, units: string[]): void {
  const file = snapshotPath(gctx);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ createdAt: new Date().toISOString(), units }, null, 2)}\n`, 'utf8');
}

const m: Module = {
  id: 'gate-semver-surface',
  name: 'Semver Surface Gate',
  category: 'gate',
  description: 'Diffs the current exported API surface against the recorded snapshot: removals mean a major bump, additions a minor one.',
  keywords: ['semver', 'api', 'breaking-change', 'snapshot'],
  features: [
    { id: 'gate-semver-surface:snapshot-baseline', name: 'Snapshot baseline', description: 'The full export list is stored as a JSON snapshot under the artifacts directory for run-over-run comparison.', kind: 'check' },
    { id: 'gate-semver-surface:drift-detect', name: 'Drift detect', description: 'Compares the live surface against the snapshot and classifies every difference as added or removed.', kind: 'check' },
    { id: 'gate-semver-surface:baseline-create', name: 'Baseline create', description: 'When no snapshot exists the current surface is written as the first baseline, reported as a pass with a note.', kind: 'check' },
    { id: 'gate-semver-surface:major-change-flag', name: 'Major change flag', description: 'Removed exports are flagged as requiring a major version bump before the gate passes.', kind: 'check' },
  ],
  register(ctx) {
    const driftCheck: GateCheck = {
      id: 'gate-semver-surface:drift',
      name: 'API surface drift',
      severity: 'error',
      description: 'Fails on removed exports (major), warns on added exports (minor), passes when identical.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-semver-surface:drift';
        try {
          const current = currentSurface(gctx);
          if (current === null) {
            return res(id, 'skip', 'error', 'no port manifest — surface drift check skipped', []);
          }
          const { exists, snap } = readSnapshot(gctx);
          if (!exists) {
            return res(id, 'skip', 'error', 'no api-snapshot baseline yet — the baseline check creates it this run', []);
          }
          if (snap === null) {
            return res(id, 'fail', 'error', 'api-snapshot.json is corrupt — delete it to re-baseline', []);
          }
          const prev = new Set(snap.units);
          const now = new Set(current);
          const removed = snap.units.filter((u) => !now.has(u));
          const added = current.filter((u) => !prev.has(u));
          if (removed.length > 0) {
            return res(id, 'fail', 'error', `API surface shrank: ${removed.length} exports removed — MAJOR version bump required (major-change-flag)`, removed.slice(0, 10));
          }
          if (added.length > 0) {
            return res(id, 'warn', 'error', `${added.length} exports added — minor version bump before release (drift-detect)`, added.slice(0, 10));
          }
          return res(id, 'pass', 'error', `API surface identical to baseline (${current.length} exports, snapshotted ${snap.createdAt ?? 'unknown date'})`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const baselineCheck: GateCheck = {
      id: 'gate-semver-surface:baseline',
      name: 'Surface baseline',
      severity: 'warn',
      description: 'Creates the API snapshot when missing; reports the existing baseline otherwise.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-semver-surface:baseline';
        try {
          const current = currentSurface(gctx);
          if (current === null) {
            return res(id, 'skip', 'warn', 'no port manifest — nothing to baseline', []);
          }
          const { exists, snap } = readSnapshot(gctx);
          if (exists) {
            if (snap === null) {
              return res(id, 'warn', 'warn', 'api-snapshot.json is corrupt — delete it to re-baseline', []);
            }
            return res(id, 'pass', 'warn', `baseline present (${snap.units.length} exports, created ${snap.createdAt ?? 'unknown date'}) (snapshot-baseline)`, []);
          }
          try {
            writeSnapshot(gctx, current);
          } catch (writeErr) {
            return res(id, 'fail', 'warn', `cannot write baseline snapshot: ${errText(writeErr)}`, []);
          }
          return res(id, 'pass', 'warn', `baseline created: ${current.length} exports recorded — future gate runs detect drift (baseline-create)`, [
            `snapshot: ${path.relative(gctx.projectRoot, snapshotPath(gctx))}`,
          ]);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(driftCheck);
    ctx.registerCheck(baselineCheck);
  },
};

export default m;
