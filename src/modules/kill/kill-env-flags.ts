import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-env-flags — gate check over the TA_UNIT_<NAME>=original|port runtime
 * switches. It scans the environment for the TA_UNIT_ prefix, validates every
 * value, resolves each unit's effective implementation through the documented
 * precedence chain (TA_KILL_ALL > TA_UNIT_<NAME> > config kill section >
 * .ta/kill-switches.json state > default port), and writes an auditable
 * snapshot of the decisions to .ta/kill-env.json.
 */

type Side = 'original' | 'port';

interface FlagRow {
  env: string;
  unit: string;
  value: Side;
  effective: Side;
  source: string;
}

const ENV_PREFIX = 'TA_UNIT_';
const VALID = new Set(['original', 'port']);

function envFlagUnit(name: string): string | null {
  const rest = name.slice(ENV_PREFIX.length);
  return /^[A-Z0-9_]+$/.test(rest) ? rest.toLowerCase().replace(/_/g, '-') : null;
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'error', summary, details };
}

async function registrySide(file: string): Promise<Map<string, Side>> {
  const map = new Map<string, Side>();
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as { units?: Record<string, { state?: unknown }> };
    const units = raw.units && typeof raw.units === 'object' ? raw.units : {};
    for (const [unit, s] of Object.entries(units)) {
      const state = typeof s === 'object' && s !== null ? (s as { state?: unknown }).state : undefined;
      if (state === 'killed') map.set(unit, 'original');
      else if (state === 'active') map.set(unit, 'port');
    }
  } catch {
    /* no registry file yet — every unit defaults */
  }
  return map;
}

function configSide(raw: Record<string, unknown>, unit: string): Side | undefined {
  const kill = raw['kill'];
  if (typeof kill !== 'object' || kill === null) return undefined;
  const units = (kill as Record<string, unknown>)['units'];
  if (typeof units !== 'object' || units === null) return undefined;
  const v = (units as Record<string, unknown>)[unit];
  if (typeof v === 'string' && VALID.has(v)) return v as Side;
  if (typeof v === 'object' && v !== null) {
    const st = (v as Record<string, unknown>)['state'];
    if (typeof st === 'string' && VALID.has(st)) return st as Side;
  }
  return undefined;
}

const envFlagsCheck: GateCheck = {
  id: 'kill-env-flags:env',
  name: 'TA_UNIT_* env switches',
  severity: 'error',
  description: 'Parses and validates TA_UNIT_<NAME>=original|port environment switches and resolves the effective implementation per unit with full precedence.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-env-flags:env';
    const details: string[] = [];
    const invalid: string[] = [];
    const rows: FlagRow[] = [];
    const seen = new Map<string, string>(); // unit -> env var name (first wins, duplicates reported)
    return (async (): Promise<CheckResult> => {
      try {
        const killAll = process.env['TA_KILL_ALL'];
        if (typeof killAll === 'string' && killAll !== '' && killAll !== 'original' && killAll !== 'port') {
          invalid.push(`TA_KILL_ALL=${killAll} — must be original|port (or unset)`);
        }
        const names = Object.keys(process.env).filter((k) => k.startsWith(ENV_PREFIX)).sort();
        for (const name of names) {
          const value = process.env[name] ?? '';
          const unit = envFlagUnit(name);
          if (unit === null) { invalid.push(`${name} — suffix is not a valid unit name ([A-Z0-9_])`); continue; }
          if (!VALID.has(value)) { invalid.push(`${name}=${value} — value must be original|port`); continue; }
          if (seen.has(unit)) { invalid.push(`${name} duplicates ${seen.get(unit) ?? ''} for unit '${unit}'`); continue; }
          seen.set(unit, name);
          rows.push({ env: name, unit, value: value as Side, effective: value as Side, source: 'env' });
        }

        const registry = await registrySide(path.join(gctx.config.artifactsDir, 'kill-switches.json'));
        const emergency = killAll === 'original' || killAll === 'port';
        for (const row of rows) {
          if (emergency) { row.effective = killAll === 'original' ? 'original' : 'port'; row.source = 'TA_KILL_ALL (overrides env)'; }
          const cfg = configSide(gctx.config.raw, row.unit);
          const reg = registry.get(row.unit);
          details.push(
            `${row.env}=${row.value} -> unit '${row.unit}' runs ${row.effective.toUpperCase()}` +
            ` [env beats config=${cfg ?? 'unset'}, registry=${reg ?? 'unset'}]` +
            (emergency ? ' — TA_KILL_ALL global override active' : ''),
          );
        }

        const snapshot = {
          snapshotAt: new Date().toISOString(),
          scanned: names.length,
          parsed: rows.length,
          invalid: invalid.length,
          emergencyAll: killAll === 'original' || killAll === 'port' ? killAll : null,
          flags: rows,
        };
        try {
          const file = path.join(gctx.config.artifactsDir, 'kill-env.json');
          await fsp.mkdir(path.dirname(file), { recursive: true });
          await fsp.writeFile(file, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
        } catch (err) {
          details.push(`env audit snapshot not written: ${err instanceof Error ? err.message : String(err)}`);
        }

        if (invalid.length > 0) {
          return res(id, 'fail', `${invalid.length} malformed TA_UNIT_* / TA_KILL_ALL settings — fix or unset them`, [...invalid, ...details].slice(0, 20));
        }
        if (rows.length === 0) {
          return res(id, 'pass', `no TA_UNIT_* overrides active (${names.length} scanned) — registry/config defaults apply`, [`prefix scan found ${names.length} TA_UNIT_* variables, all valid or none set`]);
        }
        return res(id, 'pass', `${rows.length} TA_UNIT_* switches parsed, validated, and audited to .ta/kill-env.json`, details);
      } catch (err) {
        return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-env-flags',
  name: 'Env Flags',
  category: 'kill',
  description: 'Gate check that parses TA_UNIT_<NAME>=original|port environment switches, validates their values, resolves the effective implementation per unit through the full precedence chain, and audits the decisions to .ta/kill-env.json.',
  keywords: ['env', 'flags', 'ta-unit', 'precedence', 'audit', 'kill'],
  features: [
    { id: 'kill-env-flags:flag-parse', name: 'Flag parse', description: 'Maps TA_UNIT_<NAME> variable names to kebab-case unit ids and accepts only original|port values; malformed names, values, and duplicate units are reported.', kind: 'check' },
    { id: 'kill-env-flags:flag-precedence', name: 'Flag precedence', description: 'Resolves each unit through the documented chain: TA_KILL_ALL > TA_UNIT_<NAME> env > config kill section > .ta/kill-switches.json state > default port.', kind: 'check' },
    { id: 'kill-env-flags:prefix-scan', name: 'Prefix scan', description: 'Scans the whole environment for the TA_UNIT_ prefix so stray or malformed switches are surfaced instead of silently ignored.', kind: 'check' },
    { id: 'kill-env-flags:env-audit', name: 'Env audit', description: 'Writes the parsed flags, effective sides, and sources to .ta/kill-env.json as a per-run audit snapshot of the environment control plane.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(envFlagsCheck);
    } catch (err) {
      ctx.log.warn(`kill-env-flags registration failed: ${String(err)}`);
    }
  },
};

export default m;
