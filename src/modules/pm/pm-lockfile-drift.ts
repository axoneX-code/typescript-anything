import { statSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * pm-lockfile-drift — the cross-PM gate check: manifest-vs-lockfile drift
 * (npm v3 root pins, pnpm root importer specifiers, yarn v1 headers),
 * staleness vs package.json mtime, multi-lockfile audits, and the
 * packageManager pin policy.
 */

const LOCKFILES: ReadonlyArray<readonly [string, string]> = [
  ['package-lock.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
];

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function parseVer(s: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmp(a: [number, number, number], b: [number, number, number]): number {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] !== b[1] ? a[1] - b[1] : a[2] - b[2];
}

/** Semver-lite satisfier: exact, ^, ~, >=, *, latest; exotic ranges defer to true. */
function satisfies(range: string, locked: string): boolean {
  const lv = parseVer(locked);
  if (lv === null) return true; // prerelease/metadata locked versions — cannot judge
  const r = range.trim();
  if (r === '*' || r === '' || r === 'latest' || r === 'x') return true;
  if (r.startsWith('>=')) { const rv = parseVer(r.slice(2)); return rv === null || cmp(lv, rv) >= 0; }
  if (r.startsWith('^')) { const rv = parseVer(r.slice(1)); return rv !== null && cmp(lv, rv) >= 0 && lv[0] === rv[0] && !(lv[0] === 0 && lv[1] !== rv[1]); }
  if (r.startsWith('~')) { const rv = parseVer(r.slice(1)); return rv !== null && cmp(lv, rv) >= 0 && lv[0] === rv[0] && lv[1] === rv[1]; }
  const rv = parseVer(r);
  return rv === null || cmp(lv, rv) === 0; // git urls / dist-tags / ranges: out of scope
}

function manifestDeps(pkg: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of ['dependencies', 'devDependencies']) {
    if (isPlainRecord(pkg[field])) for (const [name, range] of Object.entries(pkg[field] as Record<string, unknown>)) out[name] = String(range);
  }
  return out;
}

/** npm v3: locked root pins from the packages[""] entry. */
function npmRootPins(text: string): Record<string, string> | null {
  try {
    const lock: unknown = JSON.parse(text);
    if (!isPlainRecord(lock) || !isPlainRecord(lock.packages)) return null;
    const rootEntry: unknown = (lock.packages as Record<string, unknown>)[''];
    if (!isPlainRecord(rootEntry)) return null;
    const pins: Record<string, string> = {};
    for (const field of ['dependencies', 'devDependencies']) {
      if (isPlainRecord(rootEntry[field])) for (const [name, ver] of Object.entries(rootEntry[field] as Record<string, unknown>)) pins[name] = String(ver);
    }
    return pins;
  } catch { return null; }
}

/** pnpm: root importer ('.') specifiers and resolved versions. */
function pnpmRootSpecs(text: string): Record<string, { specifier: string; version: string }> {
  const specs: Record<string, { specifier: string; version: string }> = {};
  let inRoot = false, inDeps = false, current = '';
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) { inRoot = false; inDeps = false; continue; }
    if (indent === 2 && line === '.:') { inRoot = true; inDeps = false; continue; }
    if (inRoot && indent === 4 && (line === 'dependencies:' || line === 'devDependencies:')) { inDeps = true; continue; }
    if (inRoot && inDeps && indent === 6 && line.endsWith(':')) { current = line.slice(0, -1); continue; }
    if (inRoot && inDeps && indent === 8 && current) {
      const sp = /^specifier:\s*'?([^'\s]+)'?$/.exec(line);
      const vp = /^version:\s*'?([^'\s]+)'?$/.exec(line);
      if (sp) specs[current] = { specifier: sp[1] ?? '', version: specs[current]?.version ?? '' };
      if (vp && specs[current]) specs[current].version = vp[1] ?? '';
    }
  }
  return specs;
}

/** yarn v1: dependency names from the lockfile header blocks. */
function yarnNames(text: string): string[] {
  const names = new Set<string>();
  for (const raw of text.split('\n')) {
    if (raw.startsWith('#') || raw.startsWith(' ') || !raw.endsWith(':')) continue;
    for (const seg of raw.slice(0, -1).split(',')) {
      const s = seg.trim();
      const name = !s.includes('@') ? '' : s.startsWith('@') ? s.slice(0, s.lastIndexOf('@')) : s.slice(0, s.indexOf('@'));
      if (name !== '') names.add(name);
    }
  }
  return [...names];
}

const driftCheck: GateCheck = {
  id: 'pm-lockfile-drift:cross-pm',
  name: 'Cross-PM lockfile drift',
  severity: 'error',
  description: 'Compares package.json against the detected lockfile (npm root pins, pnpm root importer, yarn v1 headers), audits coexisting lockfiles, checks staleness, and enforces the packageManager pin.',
  run(gctx: GateContext): CheckResult {
    const id = 'pm-lockfile-drift:cross-pm';
    try {
      const details: string[] = [];
      let fails = 0, warns = 0;
      const present = LOCKFILES.filter(([file]) => gctx.readFileText(file) !== null);
      const pkgText = gctx.readFileText('package.json');
      if (pkgText === null && present.length === 0) {
        return { check: id, status: 'skip', severity: 'warn', summary: 'no package.json and no lockfile — cross-PM drift check skipped', details };
      }
      if (present.length > 1) {
        details.push(`audit: ${present.length} lockfiles coexist (${present.map(([f]) => f).join(', ')}) — one manager must win; delete the strays`); fails++;
      } else if (present.length === 1) {
        details.push(`audit: single lockfile (${present[0]?.[0]}) — manager family ${present[0]?.[1]}`);
      }
      if (pkgText !== null) {
        let pkg: Record<string, unknown> | null = null;
        try { const v: unknown = JSON.parse(pkgText); pkg = isPlainRecord(v) ? v : null; } catch { pkg = null; }
        const pm = typeof pkg?.packageManager === 'string' ? pkg.packageManager : null;
        const family = present[0]?.[1];
        if (pm !== null && family !== undefined && !pm.startsWith(`${family}@`)) {
          details.push(`policy: packageManager pins ${pm} but the lockfile family is ${family} — align the pin with the lock`); warns++;
        } else if (pm !== null) {
          details.push(`policy: packageManager ${pm} matches the ${family} lockfile`);
        } else if (family !== undefined) {
          details.push(`policy: no packageManager pin for the ${family} lockfile — corepack-style pinning makes installs deterministic`); warns++;
        }
        const deps = pkg === null ? {} : manifestDeps(pkg);
        if (family === 'npm') {
          const pins = npmRootPins(gctx.readFileText('package-lock.json') ?? '');
          if (pins === null) { details.push('drift: package-lock.json is unparsable (or not the v2/v3 packages format) — regenerate it'); warns++; }
          else {
            for (const [name, range] of Object.entries(deps)) {
              if (!(name in pins)) { details.push(`drift: ${name}@${range} declared in package.json but absent from the lock root — regenerate the lockfile`); fails++; }
              else if (!satisfies(range, pins[name] ?? '')) { details.push(`drift: ${name} locked at ${pins[name]} does not satisfy ${range}`); fails++; }
            }
            const stale = Object.keys(pins).filter((n) => !(n in deps));
            if (stale.length > 0) details.push(`drift: ${stale.length} root pin(s) no longer declared (optional/peer or removed): ${stale.slice(0, 8).join(', ')}`);
          }
        } else if (family === 'pnpm') {
          const specs = pnpmRootSpecs(gctx.readFileText('pnpm-lock.yaml') ?? '');
          for (const [name, range] of Object.entries(deps)) {
            const spec = specs[name];
            if (spec === undefined) { details.push(`drift: ${name}@${range} missing from the pnpm root importer — run pnpm install`); fails++; }
            else if (spec.specifier !== range) { details.push(`drift: ${name} specifier ${spec.specifier} != package.json ${range}`); fails++; }
            else if (spec.version !== '' && !satisfies(range, spec.version)) { details.push(`drift: ${name} locked at ${spec.version} does not satisfy ${range}`); fails++; }
          }
        } else if (family === 'yarn') {
          const names = yarnNames(gctx.readFileText('yarn.lock') ?? '');
          for (const name of Object.keys(deps)) {
            if (!names.includes(name)) { details.push(`drift: ${name} declared in package.json but no yarn.lock block exists — run yarn install`); fails++; }
          }
        } else if (family === 'bun') {
          details.push('drift: bun.lockb is a binary lockfile — name-level drift cannot be parsed; rely on bun install --frozen-lockfile');
        }
      }
      if (present.length > 0 && pkgText !== null) {
        const lock = present[0]?.[0];
        try {
          const lockM = statSync(path.join(gctx.projectRoot, lock ?? '')).mtimeMs;
          const pkgM = statSync(path.join(gctx.projectRoot, 'package.json')).mtimeMs;
          if (lockM < pkgM) { details.push(`staleness: ${lock} is older than package.json — the lock predates manifest changes`); warns++; }
          else details.push(`staleness: ${lock} is at least as fresh as package.json`);
        } catch { details.push('staleness: mtimes unavailable — skipped'); }
      }
      const status: CheckResult['status'] = fails > 0 ? 'fail' : warns > 0 ? 'warn' : 'pass';
      const summary = fails > 0 ? `${fails} hard drift/audit failure(s)` : warns > 0 ? `${warns} policy/staleness warning(s)` : 'manifest, lockfile, and packageManager pin agree';
      return { check: id, status, severity: 'error', summary: `${summary} (cross-PM)`, details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'pm-lockfile-drift',
  name: 'Lockfile Drift',
  category: 'pm',
  description: 'Cross-PM gate check that compares package.json against the detected lockfile, flags multi-lockfile conflicts, stale locks, and packageManager pin mismatches in `ta gate` / `ta ci`.',
  keywords: ['lockfile', 'drift', 'npm', 'pnpm', 'yarn', 'gate'],
  features: [
    { id: 'pm-lockfile-drift:manifest-drift', name: 'Manifest drift', description: 'Compares package.json dependency ranges against npm lock root pins (with a semver-lite satisfier), pnpm root importer specifiers, or yarn v1 header names.', kind: 'check' },
    { id: 'pm-lockfile-drift:staleness', name: 'Staleness', description: 'Stats the lockfile and package.json mtimes and warns when the lock predates manifest changes.', kind: 'check' },
    { id: 'pm-lockfile-drift:multi-lockfile-audit', name: 'Multi-lockfile audit', description: 'Fails when two or more lockfiles (npm/pnpm/yarn/bun) coexist in the project root — one manager must win.', kind: 'check' },
    { id: 'pm-lockfile-drift:package-manager-policy', name: 'Package manager policy', description: 'Enforces the packageManager pin: mismatching families warn, missing pins for a present lockfile suggest corepack-style pinning.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(driftCheck);
  },
};

export default m;
