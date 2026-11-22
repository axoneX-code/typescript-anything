import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * swap-version-pins — pins and audits port dependency versions. The first
 * run records package.json runtime dependencies into .ta/pins.json (pin
 * baseline); later runs detect drift between pins and the live manifest.
 * Exact x.y.z values are locked pins — ranges are unlocked warnings.
 * Upward drift is a bump (the pin is re-pinned automatically); removals
 * and downgrades fail.
 */

interface PinFile { createdAt: string; pins: Record<string, string> }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function strMap(v: unknown): Record<string, string> {
  if (!isRecord(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val;
  return out;
}

const EXACT_RE = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;

function parseExact(v: string): [number, number, number] | null {
  const m = EXACT_RE.exec(v.trim());
  if (m === null) return null;
  return [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] !== b[0] ? Math.sign(a[0] - b[0]) : a[1] !== b[1] ? Math.sign(a[1] - b[1]) : Math.sign(a[2] - b[2]);
}

function pinsPath(gctx: GateContext): string {
  return path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'pins.json');
}

function readPins(gctx: GateContext): { exists: boolean; file: PinFile | null; corrupt: boolean } {
  const p = pinsPath(gctx);
  if (!existsSync(p)) return { exists: false, file: null, corrupt: false };
  try {
    const v: unknown = JSON.parse(readFileSync(p, 'utf8'));
    if (isRecord(v) && typeof v['createdAt'] === 'string' && isRecord(v['pins'])) {
      return { exists: true, file: { createdAt: v['createdAt'], pins: strMap(v['pins']) }, corrupt: false };
    }
    return { exists: true, file: null, corrupt: true };
  } catch {
    return { exists: true, file: null, corrupt: true };
  }
}

function writePins(gctx: GateContext, pins: Record<string, string>): void {
  const p = pinsPath(gctx);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify({ createdAt: new Date().toISOString(), pins }, null, 2)}\n`, 'utf8');
}

const pinsCheck: GateCheck = {
  id: 'swap-version-pins:pins',
  name: 'Port version pins',
  severity: 'error',
  description: 'Pins port dependency versions into .ta/pins.json and detects drift: unlocked ranges warn, upward drift re-pins (bump), removals and downgrades fail.',
  run(gctx: GateContext): CheckResult {
    const id = 'swap-version-pins:pins';
    try {
      const pkgText = gctx.readFileText('package.json');
      if (pkgText === null) {
        return { check: id, status: 'skip', severity: 'warn', summary: 'no package.json — version pin check skipped', details: [] };
      }
      let pkg: Record<string, unknown>;
      try {
        pkg = JSON.parse(pkgText) as Record<string, unknown>;
      } catch {
        return { check: id, status: 'fail', severity: 'warn', summary: 'package.json is not valid JSON', details: [] };
      }
      const deps = strMap(pkg['dependencies']);
      const state = readPins(gctx);
      if (state.corrupt) {
        return { check: id, status: 'fail', severity: 'error', summary: 'pins.json is corrupt — delete it to re-baseline the pins', details: [pinsPath(gctx)] };
      }
      if (!state.exists || state.file === null) { // pin: baseline on first run
        writePins(gctx, deps);
        return {
          check: id, status: 'pass', severity: 'error',
          summary: `pin baseline created: ${Object.keys(deps).length} runtime dependency version(s) recorded — future runs detect drift (pin)`,
          details: [path.relative(gctx.projectRoot, pinsPath(gctx))],
        };
      }
      const pins = state.file.pins;
      const details: string[] = [];
      let failing = false;
      let warning = false;
      const rePin: Record<string, string> = {};

      for (const [name, pinned] of Object.entries(pins)) {
        if (!(name in deps)) { failing = true; details.push(`drift: pinned '${name}@${pinned}' removed from package.json dependencies`); continue; }
        const current = deps[name] ?? '';
        if (current === pinned) continue;
        const a = parseExact(pinned);
        const b = parseExact(current);
        if (a === null) { warning = true; details.push(`lock: pin '${name}@${pinned}' is not an exact version — re-pin with an x.y.z value (lock)`); continue; }
        if (b === null) { warning = true; details.push(`lock: current '${name}@${current}' is a range — cannot compare to pin ${pinned} (lock)`); continue; }
        if (compare(b, a) > 0) { // bump: upward drift re-pins automatically
          warning = true;
          rePin[name] = current;
          details.push(`bump: '${name}' pinned ${pinned} -> current ${current} — pin updated this run (bump)`);
        } else {
          failing = true;
          details.push(`drift: '${name}' downgraded ${pinned} -> ${current} relative to the pin`);
        }
      }
      for (const name of Object.keys(deps)) {
        if (!(name in pins)) details.push(`unpinned: new dependency '${name}@${deps[name]}' — re-baseline pins.json to pin it`);
      }
      if (Object.keys(rePin).length > 0) { // persist bumps so the next run is clean
        writePins(gctx, { ...pins, ...rePin });
        details.push(`pins.json re-pinned for ${Object.keys(rePin).length} bumped dependency(ies)`);
      }
      if (details.length === 0) {
        return {
          check: id, status: 'pass', severity: 'error',
          summary: `all ${Object.keys(pins).length} pinned version(s) match package.json exactly (locked, no drift; baseline ${state.file.createdAt})`,
          details: [],
        };
      }
      return {
        check: id, status: failing ? 'fail' : 'warn', severity: 'error',
        summary: `version pins ${failing ? 'failing' : 'warning'}: ${Object.keys(pins).length} pin(s), ${details.length} finding(s) (bumps re-pinned: ${Object.keys(rePin).length})`,
        details: details.slice(0, 20),
      };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'swap-version-pins',
  name: 'Version Pins',
  category: 'swap',
  description: 'Pins port dependency versions to .ta/pins.json and detects drift on every gate run: exact locks are enforced, upward drift is a re-pinned bump, removals and downgrades fail.',
  keywords: ['version', 'pin', 'lock', 'drift', 'bump'],
  features: [
    { id: 'swap-version-pins:pin', name: 'Pin', description: 'The first run snapshots every runtime dependency version into .ta/pins.json as the baseline; later runs compare against it.', kind: 'check' },
    { id: 'swap-version-pins:lock', name: 'Lock', description: 'Pins must be exact x.y.z values — range-shaped pins (or current values) produce explicit unlock warnings instead of silent comparisons.', kind: 'policy' },
    { id: 'swap-version-pins:drift-detect', name: 'Drift detect', description: 'Any pinned dependency that changed or vanished from package.json is reported per name with both versions.', kind: 'check' },
    { id: 'swap-version-pins:bump', name: 'Bump', description: 'Upward drift (current > pinned) re-pins pins.json automatically and is reported as a warn; downward drift fails the check.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCheck(pinsCheck);
  },
};

export default m;
