import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-symbol-version — gate check for ABI version stamping: a
 * NODE_MODULE_VERSION compat matrix locates the running Node major, the
 * exported symbol surface (from the port manifest) is hashed into an ABI
 * hash with baseline persistence under the artifacts dir, entry-point
 * version pins (napi_module_init / NODE_MODULE_VERSION / process.versions)
 * are audited against present .node binaries, and an ABI-hash drift without
 * a package.json version bump is reported as a required semver decision.
 */

const NODE_ABI: readonly { abi: number; majors: string }[] = [
  { abi: 72, majors: '12.x' }, { abi: 79, majors: '13.x' }, { abi: 83, majors: '14.x' },
  { abi: 93, majors: '16.x' }, { abi: 102, majors: '17.x' }, { abi: 108, majors: '18.x' },
  { abi: 115, majors: '20.x' }, { abi: 127, majors: '22.x' }, { abi: 131, majors: '23.x' },
];

const EXPORT_RE = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
const PIN_RE = /\b(?:napi_module_init|NAPI_MODULE_INIT|NODE_MODULE_VERSION|napi_create_module|process\.versions\.napi|napi_version|napi_module_get_metadata)\b/;

interface Baseline { abiHash: string; units: number; version: string | null; createdAt: string }

function hashUnits(units: string[]): string {
  return createHash('sha256').update(units.join('\n')).digest('hex').slice(0, 16);
}

function surfaceUnits(gctx: GateContext): string[] | null {
  const man = gctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const units = new Set<string>();
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const out = (f as Record<string, unknown>).out;
    if (typeof out !== 'string') continue;
    const text = gctx.readFileText(out);
    if (text === null) continue;
    EXPORT_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EXPORT_RE.exec(text)) !== null) units.add(`${out}#${m[1] ?? ''}`);
  }
  return units.size === 0 ? null : [...units].sort();
}

function baselinePath(gctx: GateContext): string {
  return path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'abi-hash.json');
}

function readBaseline(gctx: GateContext): { exists: boolean; snap: Baseline | null } {
  try {
    const v: unknown = JSON.parse(readFileSync(baselinePath(gctx), 'utf8'));
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      const r = v as Record<string, unknown>;
      if (typeof r.abiHash === 'string' && typeof r.units === 'number') {
        return { exists: true, snap: { abiHash: r.abiHash, units: r.units, version: typeof r.version === 'string' ? r.version : null, createdAt: typeof r.createdAt === 'string' ? r.createdAt : '' } };
      }
    }
    return { exists: true, snap: null };
  } catch { return { exists: false, snap: null }; }
}

function writeBaseline(gctx: GateContext, snap: Baseline): void {
  const file = baselinePath(gctx);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(snap, null, 2)}\n`, 'utf8');
}

function pkgVersion(gctx: GateContext): string | null {
  try {
    const pkg: unknown = JSON.parse(readFileSync(path.resolve(gctx.projectRoot, 'package.json'), 'utf8'));
    if (typeof pkg === 'object' && pkg !== null && typeof (pkg as Record<string, unknown>).version === 'string') {
      return (pkg as Record<string, unknown>).version as string;
    }
  } catch { /* no package.json or no version — reported as null */ }
  return null;
}

const m: Module = {
  id: 'interop-symbol-version',
  name: 'Symbol Version',
  category: 'interop',
  description: 'ABI version stamping and guard: NODE_MODULE_VERSION compat matrix for the running Node, an ABI hash of the exported symbol surface with a persisted baseline, entry-point version-pin auditing, and semver bump enforcement on ABI drift.',
  keywords: ['abi', 'semver', 'napi', 'node-module-version', 'hash', 'guard'],
  features: [
    { id: 'interop-symbol-version:compat-matrix', name: 'Compat matrix', description: 'A recorded NODE_MODULE_VERSION -> Node major matrix (72→12.x … 131→23.x) resolves the running ABI and reports unknown ABIs as unmatrixed.', kind: 'utility' },
    { id: 'interop-symbol-version:abi-hash', name: 'ABI hash', description: 'The exported symbol surface (manifest out files, sorted file#export units) is sha256-hashed to a 16-hex ABI fingerprint persisted as the artifacts baseline.', kind: 'check' },
    { id: 'interop-symbol-version:version-guard', name: 'Version guard', description: 'Sources are scanned for napi_module_init / NODE_MODULE_VERSION / process.versions pins — .node binaries present without any pin are flagged.', kind: 'check' },
    { id: 'interop-symbol-version:semver-bump', name: 'Semver bump', description: 'ABI-hash drift is compared against the package.json version: an unchanged version means a bump decision is still owed; a moved version is recorded as the bump.', kind: 'policy' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-symbol-version:guard',
      name: 'ABI symbol version guard',
      severity: 'warn',
      description: 'Resolves the running ABI, hashes the export surface, audits version pins, and enforces semver bumps on ABI drift.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-symbol-version:guard';
        try {
          const currentAbi = Number(process.versions.modules ?? 0);
          const row = NODE_ABI.find((r) => r.abi === currentAbi) ?? null;
          const details: string[] = [`compat matrix: running node ABI ${currentAbi}${row ? ` -> Node ${row.majors}` : ' — not in the recorded matrix'}`];
          const nodeFiles = gctx.listFiles('.', (rel) => rel.endsWith('.node'));
          const pinFiles: string[] = [];
          const sources = gctx.listFiles('.', (rel) => /\.(?:[cm]?[jt]s)$/.test(rel));
          for (const rel of sources.slice(0, 300)) {
            const text = gctx.readFileText(rel);
            if (text !== null && PIN_RE.test(text)) pinFiles.push(rel);
          }
          details.push(`version guard: ${nodeFiles.length} .node binary(ies), ${pinFiles.length} ABI-pin reference(s)${nodeFiles.length > 0 && pinFiles.length === 0 ? ' — binaries present but no ABI version pin found' : ''}`);
          const units = surfaceUnits(gctx);
          if (units === null) {
            if (nodeFiles.length === 0 && pinFiles.length === 0) {
              return { check: id, status: 'skip', severity: 'warn', summary: 'no native binding surface (no manifest exports, no .node binaries, no ABI pins) — guard skipped', details };
            }
            return { check: id, status: 'pass', severity: 'warn', summary: `guard matrix and pins audited (${details.join('; ')})`, details };
          }
          const hash = hashUnits(units);
          const { exists, snap } = readBaseline(gctx);
          if (!exists) {
            writeBaseline(gctx, { abiHash: hash, units: units.length, version: pkgVersion(gctx), createdAt: new Date().toISOString() });
            return { check: id, status: 'pass', severity: 'warn', summary: `ABI baseline created: ${hash} over ${units.length} export units — future runs detect drift`, details };
          }
          if (snap === null) {
            return { check: id, status: 'fail', severity: 'warn', summary: 'abi-hash.json is corrupt — delete it to re-baseline', details };
          }
          if (snap.abiHash !== hash) {
            const version = pkgVersion(gctx);
            if (version === snap.version) {
              return { check: id, status: 'warn', severity: 'warn', summary: `ABI surface changed (${snap.abiHash} -> ${hash}) but package version stayed ${version ?? 'unset'} — semver bump decision owed (breaking if symbols were removed)`, details };
            }
            writeBaseline(gctx, { abiHash: hash, units: units.length, version, createdAt: new Date().toISOString() });
            details.push(`semver bump recorded: ${snap.version ?? 'unset'} -> ${version ?? 'unset'}`);
            return { check: id, status: 'pass', severity: 'warn', summary: `ABI drift ${snap.abiHash} -> ${hash} carries a version bump (${version ?? 'unset'})`, details };
          }
          if (!existsSync(baselinePath(gctx))) writeBaseline(gctx, snap);
          return { check: id, status: 'pass', severity: 'warn', summary: `ABI surface identical to baseline (${hash}, ${units.length} units, pinned ${snap.createdAt || 'unknown date'})`, details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
