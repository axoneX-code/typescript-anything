import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-config-layer — gate check for the `kill` section of the config file.
 * It parses the section, validates every unit entry (accepting both the
 * 'original'|'port' string shorthand and the full {state, owner, reason}
 * object form — normalizing the shorthand into the full layer), rejects
 * unknown keys and malformed values, and resolves each unit's live
 * precedence chain (TA_KILL_ALL > TA_UNIT_* env > config > registry file >
 * default port).
 */

type Side = 'original' | 'port';

const VALID = new Set(['original', 'port']);
const KNOWN_KEYS = new Set(['units', 'enabled', 'percent']);
const ENV_PREFIX = 'TA_UNIT_';

interface Normalized { unit: string; side: Side | null; owner?: string; reason?: string; }

function normalize(v: unknown): Normalized | null {
  if (typeof v === 'string' && VALID.has(v)) return { unit: '', side: v as Side };
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    const state = o['state'];
    if (typeof state === 'string' && VALID.has(state)) {
      return { unit: '', side: state as Side, owner: typeof o['owner'] === 'string' ? o['owner'] : undefined, reason: typeof o['reason'] === 'string' ? o['reason'] : undefined };
    }
  }
  return null;
}

async function registrySides(artifactsDir: string): Promise<Map<string, Side>> {
  const map = new Map<string, Side>();
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(artifactsDir, 'kill-switches.json'), 'utf8')) as { units?: Record<string, { state?: unknown }> };
    for (const [unit, s] of Object.entries(raw.units ?? {})) {
      if (s && typeof s === 'object') {
        const st = (s as { state?: unknown }).state;
        if (st === 'killed') map.set(unit, 'original');
        else if (st === 'active') map.set(unit, 'port');
      }
    }
  } catch {
    /* registry absent — layer simply does not apply */
  }
  return map;
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'error', summary, details };
}

const configLayerCheck: GateCheck = {
  id: 'kill-config-layer:section',
  name: 'Kill config section',
  severity: 'error',
  description: 'Validates the config-file kill section (units, enabled, percent), normalizes shorthand values, and resolves each unit\'s effective side through the full precedence chain.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-config-layer:section';
    return (async (): Promise<CheckResult> => {
      try {
        const section = gctx.config.raw['kill'];
        if (typeof section !== 'object' || section === null || Array.isArray(section)) {
          return res(id, 'skip', 'no kill section in the config file — env and registry defaults apply', ['add a `kill: { units: { <unit>: original | port } }` section to layer config between env flags and the registry']);
        }
        const cfg = section as Record<string, unknown>;
        const details: string[] = [];
        const invalid: string[] = [];

        for (const key of Object.keys(cfg)) {
          if (!KNOWN_KEYS.has(key)) invalid.push(`kill.${key} — unknown key (allowed: ${[...KNOWN_KEYS].join(', ')})`);
        }
        if (cfg['enabled'] !== undefined && typeof cfg['enabled'] !== 'boolean') invalid.push(`kill.enabled — must be boolean, got ${JSON.stringify(cfg['enabled'])}`);
        if (cfg['percent'] !== undefined) {
          const p = Number(cfg['percent']);
          if (!Number.isFinite(p) || p < 0 || p > 100) invalid.push(`kill.percent — must be 0..100, got ${JSON.stringify(cfg['percent'])}`);
          else details.push(`kill.percent = ${p} (default rollout percentage for units without an explicit side)`);
        }

        const unitsRaw = cfg['units'];
        const normalized: Normalized[] = [];
        if (unitsRaw !== undefined) {
          if (typeof unitsRaw !== 'object' || unitsRaw === null || Array.isArray(unitsRaw)) {
            invalid.push('kill.units — must be an object mapping unit -> side');
          } else {
            for (const [unit, v] of Object.entries(unitsRaw as Record<string, unknown>)) {
              if (!/^[a-z0-9][a-z0-9._-]*$/.test(unit)) { invalid.push(`kill.units.${unit} — unit ids must be kebab-case identifiers`); continue; }
              const n = normalize(v);
              if (n === null) { invalid.push(`kill.units.${unit} — value must be original|port or {state, owner?, reason?}, got ${JSON.stringify(v)}`); continue; }
              normalized.push({ ...n, unit });
              const shorthand = typeof v === 'string';
              details.push(`kill.units.${unit} = ${n.side}${shorthand ? ' (string shorthand layered into {state})' : ''}${n.owner !== undefined ? ` owner=${n.owner}` : ''}${n.reason !== undefined ? ` reason=${n.reason}` : ''}`);
            }
          }
        }

        const registry = await registrySides(gctx.config.artifactsDir);
        const killAll = process.env['TA_KILL_ALL'];
        for (const n of normalized) {
          const envName = `${ENV_PREFIX}${n.unit.toUpperCase().replace(/-/g, '_')}`;
          const envVal = process.env[envName];
          const regSide = registry.get(n.unit);
          const effective: Side = killAll === 'original' || killAll === 'port' ? (killAll as Side) : typeof envVal === 'string' && VALID.has(envVal) ? (envVal as Side) : (n.side as Side);
          details.push(`precedence ${n.unit}: ${effective} [TA_KILL_ALL=${killAll ?? 'unset'} > env ${envName}=${envVal ?? 'unset'} > config=${n.side} > registry=${regSide ?? 'unset'}]`);
        }

        if (invalid.length > 0) return res(id, 'fail', `${invalid.length} invalid kill config entr${invalid.length === 1 ? 'y' : 'ies'}`, [...invalid, ...details].slice(0, 20));
        return res(id, 'pass', `kill config section valid — ${normalized.length} unit entr${normalized.length === 1 ? 'y' : 'ies'} layered and resolved`, details.length > 0 ? details : ['section present with only global keys (units map empty)']);
      } catch (err) {
        return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-config-layer',
  name: 'Kill Config Layer',
  category: 'kill',
  description: 'Gate check validating the config-file kill section: unit entries in string or object form are normalized and validated, unknown keys are rejected, and every configured unit is resolved through the env > config > registry precedence chain.',
  keywords: ['config', 'layer', 'validation', 'precedence', 'kill', 'section'],
  features: [
    { id: 'kill-config-layer:section-parse', name: 'Section parse', description: 'Parses the kill section (units map, enabled, percent) from the resolved config and rejects arrays or scalars standing in for the section.', kind: 'check' },
    { id: 'kill-config-layer:section-validation', name: 'Section validation', description: 'Every units entry must be original|port or {state, owner?, reason?} with a kebab-case unit id; unknown keys, bad types, and out-of-range percent values fail the gate with per-entry details.', kind: 'policy' },
    { id: 'kill-config-layer:value-layering', name: 'Value layering', description: 'String shorthand entries are layered into the full object form during validation, so one config serves both quick toggles and documented owner/reason transitions.', kind: 'policy' },
    { id: 'kill-config-layer:resolved-precedence', name: 'Resolved precedence', description: 'For each configured unit the check resolves and prints the live chain — TA_KILL_ALL, TA_UNIT_* env, config, registry file, default port — so the effective side is never ambiguous.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(configLayerCheck);
    } catch (err) {
      ctx.log.warn(`kill-config-layer registration failed: ${String(err)}`);
    }
  },
};

export default m;
