import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-circuit-breaker — error-rate breaker over replay outcomes. The
 * replay:case hook records per-unit ok/error events into .ta/kill-breaker.json
 * and opens the circuit when the rolling error rate crosses the threshold;
 * after a cooldown the check moves open -> half-open, where fresh replay
 * events act as probes. TA_BREAKER_OVERRIDE_<UNIT> forces a state.
 */

type BreakerState = 'closed' | 'open' | 'half-open';

interface UnitBreaker {
  state: BreakerState;
  events: Array<{ ts: number; ok: boolean }>;
  openedAt: number | null;
  probes: Array<{ ts: number; ok: boolean }>;
}

interface BreakerFile {
  version: number;
  units: Record<string, UnitBreaker>;
}

interface BreakerOpts {
  threshold: number;
  minVolume: number;
  cooldownMs: number;
  window: number;
  probeNeed: number;
}

const OVERRIDE_PREFIX = 'TA_BREAKER_OVERRIDE_';

function optsFrom(raw: Record<string, unknown>): BreakerOpts {
  const v = (typeof raw['killBreaker'] === 'object' && raw['killBreaker'] !== null ? raw['killBreaker'] : {}) as Record<string, unknown>;
  const num = (key: string, def: number): number => { const n = Number(v[key]); return Number.isFinite(n) && n >= 0 ? n : def; };
  return { threshold: num('threshold', 0.5) || 0.5, minVolume: num('minVolume', 4), cooldownMs: num('cooldownMs', 60_000), window: Math.max(5, num('window', 50)), probeNeed: num('probeNeed', 3) };
}

function breakerFile(artifactsDir: string): string {
  return path.join(artifactsDir, 'kill-breaker.json');
}

function emptyUnit(): UnitBreaker {
  return { state: 'closed', events: [], openedAt: null, probes: [] };
}

async function readBreakers(file: string): Promise<BreakerFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<BreakerFile>;
    const units = raw.units && typeof raw.units === 'object' && !Array.isArray(raw.units) ? raw.units : {};
    const out: Record<string, UnitBreaker> = {};
    for (const [unit, b] of Object.entries(units)) {
      const u = typeof b === 'object' && b !== null ? (b as Partial<UnitBreaker>) : {};
      const state = u.state === 'open' || u.state === 'half-open' ? u.state : 'closed';
      out[unit] = { state, events: Array.isArray(u.events) ? u.events : [], openedAt: typeof u.openedAt === 'number' ? u.openedAt : null, probes: Array.isArray(u.probes) ? u.probes : [] };
    }
    return { version: 1, units: out };
  } catch {
    return { version: 1, units: {} };
  }
}

async function writeBreakers(file: string, data: BreakerFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function rate(u: UnitBreaker): { errors: number; total: number } {
  return { errors: u.events.filter((e) => !e.ok).length, total: u.events.length };
}

function applyEvent(u: UnitBreaker, ok: boolean, opts: BreakerOpts, now: number): string {
  u.events.push({ ts: now, ok });
  if (u.events.length > opts.window) u.events = u.events.slice(u.events.length - opts.window);
  const { errors, total } = rate(u);
  if (u.state === 'half-open') {
    u.probes.push({ ts: now, ok });
    if (!ok) { u.state = 'open'; u.openedAt = now; u.probes = []; return 'probe failed — circuit re-opened'; }
    if (u.probes.length >= opts.probeNeed) {
      const good = u.probes.length;
      u.state = 'closed'; u.openedAt = null; u.probes = [];
      return `${good} good probes — circuit closed`;
    }
    return `probe ${u.probes.length}/${opts.probeNeed} ok`;
  }
  if (u.state === 'closed' && total >= opts.minVolume && errors / total >= opts.threshold) {
    u.state = 'open'; u.openedAt = now;
    return `error rate ${(100 * errors / total).toFixed(0)}% >= ${(100 * opts.threshold).toFixed(0)}% — circuit opened`;
  }
  return u.state;
}

const unitFromEnv = (name: string): string => name.slice(OVERRIDE_PREFIX.length).toLowerCase().replace(/_/g, '-');

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'error', summary, details };
}

const breakerCheck: GateCheck = {
  id: 'kill-circuit-breaker:state',
  name: 'Kill circuit breaker',
  severity: 'error',
  description: 'Reports breaker state per unit: open units fail the gate with a kill recommendation, half-open units warn while probing, closed units report their rolling error rate.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-circuit-breaker:state';
    return (async (): Promise<CheckResult> => {
      try {
        const opts = optsFrom(gctx.config.raw);
        const file = breakerFile(gctx.config.artifactsDir);
        const data = await readBreakers(file);
        const now = Date.now();
        const details: string[] = [];
        const invalid: string[] = [];
        const overrides = new Map<string, BreakerState>();
        for (const name of Object.keys(process.env).filter((k) => k.startsWith(OVERRIDE_PREFIX)).sort()) {
          const value = process.env[name] ?? '';
          if (value !== 'open' && value !== 'closed' && value !== 'half-open') {
            invalid.push(`${name}=${value} — must be open|closed|half-open`);
            continue;
          }
          overrides.set(unitFromEnv(name), value as BreakerState);
        }
        let opened = 0, halfOpen = 0;
        const units = Object.keys(data.units).sort();
        for (const unit of units) {
          const u = data.units[unit] ?? emptyUnit();
          let note = '';
          if (u.state === 'open' && u.openedAt !== null && now - u.openedAt >= opts.cooldownMs) {
            u.state = 'half-open'; u.probes = [];
            note = `cooldown of ${opts.cooldownMs}ms elapsed — moved to half-open, next ${opts.probeNeed} replay events are probes`;
          }
          const override = overrides.get(unit);
          if (override !== undefined && override !== u.state) {
            note = `env override ${OVERRIDE_PREFIX}${unit.toUpperCase().replace(/-/g, '_')}=${override} (was ${u.state})`;
            u.state = override; u.openedAt = override === 'open' ? now : null; u.probes = [];
          }
          if (u.state === 'open') opened++;
          else if (u.state === 'half-open') halfOpen++;
          const { errors, total } = rate(u);
          details.push(`${unit}: ${u.state} — ${errors}/${total} replay errors in window${note ? ` — ${note}` : ''}${u.openedAt !== null ? ` (opened ${Math.round((now - u.openedAt) / 1000)}s ago)` : ''}`);
        }
        for (const [unit, st] of overrides) {
          if (!data.units[unit]) details.push(`${unit}: ${st} — env override for a unit with no recorded replay events yet`);
        }
        if (Object.keys(data.units).length > 0 || overrides.size > 0) await writeBreakers(file, data);
        if (invalid.length > 0) return res(id, 'fail', `${invalid.length} malformed breaker overrides`, invalid);
        if (opened > 0) return res(id, 'fail', `${opened} circuit(s) open — run \`ta kill <unit>\` for each or fix the port`, [...details, `threshold: ${(opts.threshold * 100).toFixed(0)}% errors over >= ${opts.minVolume} replay events; cooldown ${opts.cooldownMs}ms`]);
        if (halfOpen > 0) return res(id, 'warn', `${halfOpen} circuit(s) half-open — probes in flight, treat as unstable`, details);
        if (units.length === 0) return res(id, 'pass', 'no replay evidence recorded yet — all circuits closed by default', ['run `ta record` + `ta replay` to feed the breaker']);
        return res(id, 'pass', `all ${units.length} circuits closed`, details);
      } catch (err) {
        return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-circuit-breaker',
  name: 'Circuit Breaker',
  category: 'kill',
  description: 'Error-rate circuit breaker over replay outcomes: the replay:case hook opens a unit\'s circuit when its rolling error rate crosses the threshold, half-open probes close or re-open it after a cooldown, and env overrides force a state.',
  keywords: ['circuit-breaker', 'error-rate', 'half-open', 'probe', 'cooldown', 'kill'],
  features: [
    { id: 'kill-circuit-breaker:error-threshold', name: 'Error threshold', description: 'Rolling per-unit error rate over the last N replay events; crossing killBreaker.threshold (default 50% over 4+ events) opens the circuit.', kind: 'detector' },
    { id: 'kill-circuit-breaker:half-open-probe', name: 'Half-open probe', description: 'After the cooldown a unit becomes half-open and the next replay events count as probes: probeNeed good probes close the circuit, one failed probe re-opens it instantly.', kind: 'policy' },
    { id: 'kill-circuit-breaker:cooldown', name: 'Cooldown', description: 'Open circuits stay open for killBreaker.cooldownMs (default 60s) before the gate check moves them to half-open, preventing hot-loop re-entry.', kind: 'policy' },
    { id: 'kill-circuit-breaker:env-override', name: 'Env override', description: 'TA_BREAKER_OVERRIDE_<UNIT>=open|closed|half-open forces a unit\'s state (validated — malformed overrides fail the gate) and is persisted with a note.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.on('replay:case', async (payload: unknown) => {
        try {
          const p = payload as { unit?: unknown; status?: unknown };
          if (typeof p.unit !== 'string' || typeof p.status !== 'string') return;
          if (p.status === 'missing') return; // missing export is infra, not breaker evidence
          const opts = optsFrom(ctx.config.raw);
          const file = breakerFile(ctx.config.artifactsDir);
          const data = await readBreakers(file);
          const u = data.units[p.unit] ?? emptyUnit();
          applyEvent(u, p.status === 'ok', opts, Date.now());
          data.units[p.unit] = u;
          await writeBreakers(file, data);
        } catch (err) {
          ctx.log.warn(`kill-circuit-breaker event failed: ${String(err)}`);
        }
      });
      ctx.registerCheck(breakerCheck);
    } catch (err) {
      ctx.log.warn(`kill-circuit-breaker registration failed: ${String(err)}`);
    }
  },
};

export default m;
