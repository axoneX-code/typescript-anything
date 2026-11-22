import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function knob(raw: Record<string, unknown>, name: string, fallback: number): number {
  const v: unknown = raw[name];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

interface BenchRow {
  unit: string;
  jsMs?: number;
  tsMs?: number;
  speedup: number;
}

function positiveFinite(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
}

/**
 * Defensive bench.json extraction: accepts either a results array of rows or
 * a unit-keyed map, with jsMs/tsMs or js/ts/srcMs/outMs fields.
 */
function benchRows(bench: Record<string, unknown> | undefined): BenchRow[] {
  if (bench === undefined || bench === null) return [];
  const rows: BenchRow[] = [];
  const fromRow = (unit: string, r: Record<string, unknown>): BenchRow | null => {
    const jsMs = positiveFinite(r.jsMs) ?? positiveFinite(r.js) ?? positiveFinite(r.srcMs);
    const tsMs = positiveFinite(r.tsMs) ?? positiveFinite(r.ts) ?? positiveFinite(r.outMs);
    const speedup = positiveFinite(r.speedup) ?? (jsMs !== undefined && tsMs !== undefined ? jsMs / tsMs : undefined);
    if (speedup === undefined) return null;
    return { unit, jsMs, tsMs, speedup };
  };
  const results: unknown = bench.results;
  if (Array.isArray(results)) {
    for (const e of results) {
      if (typeof e !== 'object' || e === null) continue;
      const r = e as Record<string, unknown>;
      if (typeof r.unit !== 'string' || r.unit.length === 0) continue;
      const row = fromRow(r.unit, r);
      if (row !== null) rows.push(row);
    }
    return rows;
  }
  for (const [unit, v] of Object.entries(bench)) {
    if (typeof v !== 'object' || v === null) continue;
    const row = fromRow(unit, v as Record<string, unknown>);
    if (row !== null) rows.push(row);
  }
  return rows;
}

function fmtMs(v: number | undefined): string {
  return v === undefined ? '?' : `${v.toFixed(1)}ms`;
}

const m: Module = {
  id: 'gate-bench-regression',
  name: 'Bench Regression Gate',
  category: 'gate',
  description: 'Reads the bench artifact and warns when the ported code runs slower than the original beyond the configured slowdown threshold.',
  keywords: ['bench', 'regression', 'performance', 'speedup'],
  features: [
    { id: 'gate-bench-regression:slowdown-warn', name: 'Slowdown warn', description: 'Units whose ported runtime exceeds the slowdown threshold are warned with both measured numbers.', kind: 'check' },
    { id: 'gate-bench-regression:ratio-report', name: 'Ratio report', description: 'Median, minimum, and maximum speedup ratios are reported for trend watching across runs.', kind: 'check' },
    { id: 'gate-bench-regression:missing-skip', name: 'Missing skip', description: 'Without a bench artifact the check skips cleanly instead of guessing about performance.', kind: 'check' },
    { id: 'gate-bench-regression:threshold-config', name: 'Threshold config', description: 'The slowdown threshold is configurable via gate.slowdownThreshold (default 1.15x).', kind: 'check' },
  ],
  register(ctx) {
    const speedCheck: GateCheck = {
      id: 'gate-bench-regression:speed',
      name: 'Slowdown audit',
      severity: 'warn',
      description: 'Warns on units slower than the original by more than the slowdown threshold.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-bench-regression:speed';
        try {
          const bench = gctx.artifacts.bench;
          if (typeof bench !== 'object' || bench === null) {
            return res(id, 'skip', 'warn', 'no bench artifact — run ta bench first (missing-skip)', []);
          }
          const rows = benchRows(bench);
          if (rows.length === 0) {
            return res(id, 'skip', 'warn', 'bench artifact carries no comparable unit rows (missing-skip)', []);
          }
          const threshold = knob(gctx.config.raw, 'slowdownThreshold', 1.15);
          const flagged = rows.filter((r) => r.speedup < 1 && 1 / r.speedup >= threshold);
          if (flagged.length > 0) {
            const details = flagged.slice(0, 10).map((r) =>
              `${r.unit}: js ${fmtMs(r.jsMs)} vs ts ${fmtMs(r.tsMs)} — ${(1 / r.speedup).toFixed(2)}x slower (speedup ${r.speedup.toFixed(2)})`);
            return res(id, 'warn', 'warn', `${flagged.length} of ${rows.length} units regressed beyond ${threshold}x (slowdown-warn)`, details);
          }
          return res(id, 'pass', 'warn', `no unit slower than ${threshold}x across ${rows.length} benched units`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const reportCheck: GateCheck = {
      id: 'gate-bench-regression:report',
      name: 'Ratio report',
      severity: 'warn',
      description: 'Aggregates speedup ratios: median, spread, and the slowest units.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-bench-regression:report';
        try {
          const bench = gctx.artifacts.bench;
          if (typeof bench !== 'object' || bench === null) {
            return res(id, 'skip', 'warn', 'no bench artifact — ratio report skipped', []);
          }
          const rows = benchRows(bench);
          if (rows.length === 0) {
            return res(id, 'skip', 'warn', 'bench artifact carries no comparable unit rows', []);
          }
          const sorted = [...rows].sort((a, b) => a.speedup - b.speedup);
          const median = sorted[Math.floor(sorted.length / 2)]?.speedup ?? 0;
          const slowest = sorted[0];
          const fastest = sorted[sorted.length - 1];
          const details = sorted.slice(0, 5).map((r) => `${r.unit}: speedup ${r.speedup.toFixed(2)}x (js ${fmtMs(r.jsMs)} ts ${fmtMs(r.tsMs)})`);
          const summary = `median speedup ${median.toFixed(2)}x, spread ${slowest?.speedup.toFixed(2) ?? '?'}x..${fastest?.speedup.toFixed(2) ?? '?'}x over ${rows.length} units (ratio-report)`;
          return res(id, 'pass', 'warn', summary, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(speedCheck);
    ctx.registerCheck(reportCheck);
  },
};

export default m;
