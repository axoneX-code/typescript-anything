import type { Case, CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function knob(raw: Record<string, unknown>, name: string, fallback: number): number {
  const v: unknown = raw[name];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

/** Deterministic structural serialization so distinct inputs are compared by value. */
function stableString(v: unknown): string {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v);
  if (t === 'number' || t === 'boolean' || t === 'bigint') return `${t}:${String(v)}`;
  if (t === 'undefined') return 'undef';
  if (Array.isArray(v)) return `arr[${v.map(stableString).join(',')}]`;
  if (t === 'object') {
    const rec = v as Record<string, unknown>;
    const keys = Object.keys(rec).sort();
    return `obj{${keys.map((k) => `${k}=${stableString(rec[k])}`).join(',')}}`;
  }
  return 'other';
}

interface UnitStats {
  unit: string;
  cases: number;
  distinct: number;
}

function unitStats(cases: readonly Case[]): UnitStats[] {
  const byUnit = new Map<string, { seen: Set<string>; count: number }>();
  for (const c of cases) {
    if (typeof c.unit !== 'string' || c.unit.length === 0) continue;
    const entry = byUnit.get(c.unit) ?? { seen: new Set<string>(), count: 0 };
    entry.count++;
    entry.seen.add(stableString(c.input));
    byUnit.set(c.unit, entry);
  }
  return [...byUnit.entries()]
    .map(([unit, e]) => ({ unit, cases: e.count, distinct: e.seen.size }))
    .sort((a, b) => a.distinct - b.distinct || a.unit.localeCompare(b.unit));
}

const m: Module = {
  id: 'gate-coverage-proxy',
  name: 'Coverage Proxy Gate',
  category: 'gate',
  description: 'A proxy for test coverage: counts distinct recorded inputs per unit and warns when evidence is too thin to prove a port.',
  keywords: ['coverage', 'evidence', 'cases', 'distinct-inputs'],
  features: [
    { id: 'gate-coverage-proxy:distinct-input-count', name: 'Distinct input count', description: 'Recorded inputs per unit are structurally deduplicated, so repeated identical calls do not inflate coverage.', kind: 'check' },
    { id: 'gate-coverage-proxy:thin-evidence', name: 'Thin evidence', description: 'Units with fewer than the minimum distinct inputs are flagged as unproven (thin evidence).', kind: 'check' },
    { id: 'gate-coverage-proxy:per-unit-report', name: 'Per-unit report', description: 'Every unit is listed with its case count and distinct input count, thinnest first.', kind: 'check' },
    { id: 'gate-coverage-proxy:minimum-cases', name: 'Minimum cases', description: 'The distinct-input minimum is configurable (gate.minDistinctInputs, default 3).', kind: 'check' },
  ],
  register(ctx) {
    const distinctCheck: GateCheck = {
      id: 'gate-coverage-proxy:distinct',
      name: 'Distinct input audit',
      severity: 'warn',
      description: 'Warns on units whose distinct recorded input count is below the minimum.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-coverage-proxy:distinct';
        try {
          const cases = gctx.artifacts.cases;
          if (!Array.isArray(cases) || cases.length === 0) {
            return res(id, 'skip', 'warn', 'no recorded cases — run ta record before gating (thin evidence unmeasurable)', []);
          }
          const minimum = Math.max(1, Math.floor(knob(gctx.config.raw, 'minDistinctInputs', 3)));
          const stats = unitStats(cases);
          const thin = stats.filter((s) => s.distinct < minimum);
          if (thin.length > 0) {
            const details = thin.slice(0, 10).map((s) => `${s.unit}: ${s.distinct} distinct inputs across ${s.cases} cases — below minimum ${minimum} (thin evidence)`);
            return res(id, 'warn', 'warn', `${thin.length} of ${stats.length} units have thin evidence (< ${minimum} distinct inputs)`, details);
          }
          return res(id, 'pass', 'warn', `${stats.length} units all carry at least ${minimum} distinct inputs (minimum-cases satisfied)`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const diversityCheck: GateCheck = {
      id: 'gate-coverage-proxy:diversity',
      name: 'Input diversity',
      severity: 'warn',
      description: 'Reports the distinct-to-total input ratio and a per-unit report; repetitive recording is flagged.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-coverage-proxy:diversity';
        try {
          const cases = gctx.artifacts.cases;
          if (!Array.isArray(cases) || cases.length === 0) {
            return res(id, 'skip', 'warn', 'no recorded cases — diversity unmeasurable', []);
          }
          const stats = unitStats(cases);
          const totalCases = stats.reduce((sum, s) => sum + s.cases, 0);
          const totalDistinct = stats.reduce((sum, s) => sum + s.distinct, 0);
          const ratio = totalDistinct / Math.max(totalCases, 1);
          const report = stats.slice(0, 10).map((s) => `${s.unit}: ${s.distinct} distinct of ${s.cases} cases`);
          if (ratio < 0.5) {
            return res(id, 'warn', 'warn', `recording is repetitive — diversity ${ratio.toFixed(2)} (distinct ${totalDistinct} of ${totalCases})`, report);
          }
          return res(id, 'pass', 'warn', `input diversity ${ratio.toFixed(2)} across ${stats.length} units (${totalCases} cases) (per-unit-report)`, report);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(distinctCheck);
    ctx.registerCheck(diversityCheck);
  },
};

export default m;
