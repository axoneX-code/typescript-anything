import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-flap-guard — anti-flapping policy for kill toggles. It replays the
 * per-unit toggle timestamps from the .ta/kill-switches.json audit trail:
 * toggles closer together than the minimum dwell are premature (debounce),
 * a revive that did not stay killed for the dwell violates hysteresis, and
 * three or more toggles inside the flap window mark the unit flapping. The
 * analysis is persisted to .ta/kill-flap.json as the guard's audit.
 */

interface AuditEntry { ts?: string; unit?: string; action?: string; }

interface UnitAnalysis {
  unit: string;
  toggles: number;
  dwellViolations: number;
  prematureRevives: number;
  flapping: boolean;
}

interface FlapFile {
  version: number;
  analyzedAt: string;
  minDwellMs: number;
  flapWindowMs: number;
  units: UnitAnalysis[];
}

const DEFAULT_DWELL = 60_000;
const DEFAULT_WINDOW = 15 * 60_000;
const FLAP_MIN_TOGGLES = 3;

async function readAudit(file: string): Promise<AuditEntry[]> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as { audit?: AuditEntry[] };
    if (!Array.isArray(raw.audit)) return [];
    return raw.audit
      .filter((e) => typeof e.ts === 'string' && typeof e.unit === 'string' && e.unit !== '*' && (e.action === 'kill' || e.action === 'revive'))
      .map((e) => ({ ts: e.ts, unit: e.unit, action: e.action }));
  } catch {
    return [];
  }
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'warn', summary, details };
}

const flapGuardCheck: GateCheck = {
  id: 'kill-flap-guard:dwell',
  name: 'Kill flap guard',
  severity: 'warn',
  description: 'Policy check over the kill audit trail: minimum dwell between toggles, hysteresis on premature revives, and flapping bursts — analysis persisted to .ta/kill-flap.json.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-flap-guard:dwell';
    return (async (): Promise<CheckResult> => {
      try {
        const raw = gctx.config.raw;
        const cfg = (typeof raw['killFlap'] === 'object' && raw['killFlap'] !== null ? raw['killFlap'] : {}) as Record<string, unknown>;
        const dwellN = Number(cfg['minDwellMs']);
        const windowN = Number(cfg['flapWindowMs']);
        const minDwellMs = Number.isFinite(dwellN) && dwellN > 0 ? dwellN : DEFAULT_DWELL;
        const flapWindowMs = Number.isFinite(windowN) && windowN > 0 ? windowN : DEFAULT_WINDOW;

        const audit = await readAudit(path.join(gctx.config.artifactsDir, 'kill-switches.json'));
        if (audit.length === 0) {
          return res(id, 'skip', 'no kill toggles recorded — flap guard idle', ['toggle a switch with `ta kill <unit>` / `ta kill revive <unit>` to give the guard something to watch']);
        }

        const perUnit = new Map<string, Array<{ t: number; action: string }>>();
        for (const e of audit) {
          const t = Date.parse(String(e.ts));
          if (Number.isNaN(t)) continue;
          const list = perUnit.get(String(e.unit)) ?? [];
          list.push({ t, action: String(e.action) });
          perUnit.set(String(e.unit), list);
        }

        const details: string[] = [];
        const units: UnitAnalysis[] = [];
        for (const [unit, events] of [...perUnit.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          events.sort((a, b) => a.t - b.t);
          let dwellViolations = 0;
          let prematureRevives = 0;
          for (let i = 1; i < events.length; i++) {
            const gap = events[i].t - events[i - 1].t;
            if (gap < minDwellMs) {
              dwellViolations++;
              if (events[i].action === 'revive') prematureRevives++;
              details.push(`${unit}: ${events[i].action} ${Math.round(gap / 1000)}s after previous toggle — under the ${Math.round(minDwellMs / 1000)}s min dwell (debounce)`);
            }
          }
          let flapping = false;
          for (let i = 0; i < events.length && !flapping; i++) {
            let inWindow = 0;
            for (let j = i; j < events.length && events[j].t - events[i].t <= flapWindowMs; j++) inWindow++;
            if (inWindow >= FLAP_MIN_TOGGLES) flapping = true;
          }
          if (flapping) details.push(`${unit}: FLAPPING — ${events.length} toggles within ${Math.round(flapWindowMs / 60000)}m window`);
          units.push({ unit, toggles: events.length, dwellViolations, prematureRevives, flapping });
        }

        const flapFile: FlapFile = { version: 1, analyzedAt: new Date().toISOString(), minDwellMs, flapWindowMs, units };
        try {
          const file = path.join(gctx.config.artifactsDir, 'kill-flap.json');
          await fsp.mkdir(path.dirname(file), { recursive: true });
          await fsp.writeFile(file, JSON.stringify(flapFile, null, 2) + '\n', 'utf8');
        } catch (err) {
          details.push(`flap audit not written: ${err instanceof Error ? err.message : String(err)}`);
        }

        const violations = units.reduce((a, u) => a + u.dwellViolations, 0);
        const flappingUnits = units.filter((u) => u.flapping).length;
        if (violations === 0 && flappingUnits === 0) {
          return res(id, 'pass', `no flapping — ${units.length} unit(s) observed, all toggles respect the ${Math.round(minDwellMs / 1000)}s dwell`, units.map((u) => `${u.unit}: ${u.toggles} toggle(s), 0 dwell violations`));
        }
        return res(id, 'fail', `${violations} dwell violation(s), ${flappingUnits} flapping unit(s) — toggle discipline required`, [
          ...details,
          `hysteresis: a revived unit must stay revived; a killed unit must stay killed for >= ${Math.round(minDwellMs / 1000)}s before toggling back`,
          'analysis artifact: .ta/kill-flap.json',
        ].slice(0, 20));
      } catch (err) {
        return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-flap-guard',
  name: 'Flap Guard',
  category: 'kill',
  description: 'Anti-flapping policy check over the kill audit trail: minimum dwell between toggles, hysteresis against premature revives, and flapping-burst detection, with the per-unit analysis persisted to .ta/kill-flap.json.',
  keywords: ['flap', 'debounce', 'hysteresis', 'dwell', 'policy', 'kill'],
  features: [
    { id: 'kill-flap-guard:min-dwell', name: 'Min dwell', description: 'Any two consecutive toggles of a unit closer than killFlap.minDwellMs (default 60s) are flagged — rapid flip-flopping is the anti-pattern the guard exists to stop.', kind: 'policy' },
    { id: 'kill-flap-guard:hysteresis', name: 'Hysteresis', description: 'A revive arriving before the killed state has dwelt for the full minimum is counted separately as a premature revive, so the report distinguishes indecision from noise.', kind: 'policy' },
    { id: 'kill-flap-guard:debounce-window', name: 'Debounce window', description: 'Three or more toggles of one unit inside killFlap.flapWindowMs (default 15m) collapse into a single flapping verdict for that unit instead of N separate complaints.', kind: 'policy' },
    { id: 'kill-flap-guard:flap-audit', name: 'Flap audit', description: 'The guard\'s verdict per unit — toggles, dwell violations, premature revives, flapping flag — is written to .ta/kill-flap.json as its own auditable analysis artifact.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(flapGuardCheck);
    } catch (err) {
      ctx.log.warn(`kill-flap-guard registration failed: ${String(err)}`);
    }
  },
};

export default m;
