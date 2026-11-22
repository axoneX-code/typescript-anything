import path from 'node:path';
import type { Module, ReporterSection, GateCheck, GateContext, CheckResult } from '../../types.js';
import { readJson } from '../../util.js';

type Side = { name: string; p95: number; p99: number };
type BenchFile = { unit?: string; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

function fromRecord(rec: Record<string, unknown> | null | undefined): BenchFile | null {
  if (!rec) return null;
  return {
    unit: rec.unit as string | undefined,
    original: rec.original as Side | undefined,
    ported: rec.ported as Side | undefined,
  };
}

const P95_FACTOR = 1.25;
const P99_FACTOR = 1.5;

type SlaRow = { label: string; factor: number; original: number; ported: number; ratio: number; limit: number; ok: boolean };
type SlaVerdict = { rows: SlaRow[]; overall: 'PASS' | 'FAIL'; covered: boolean; unit: string };

function evalSla(bench: BenchFile): SlaVerdict {
  const a = bench.original;
  const b = bench.ported;
  const unit = bench.unit ?? 'mixed';
  const has = (s: Side | undefined): s is Side =>
    !!s && typeof s.p95 === 'number' && typeof s.p99 === 'number' && Number.isFinite(s.p95) && Number.isFinite(s.p99);
  if (!has(a) || !has(b)) return { rows: [], overall: 'FAIL', covered: false, unit };
  const mk = (label: string, factor: number, original: number, ported: number): SlaRow => {
    const limit = original * factor;
    const ratio = original > 0 ? ported / original : ported === 0 ? 0 : Infinity;
    return { label, factor, original, ported, limit, ratio: Number.isFinite(ratio) ? ratio : Infinity, ok: ported <= limit };
  };
  const rows = [
    mk('p95', P95_FACTOR, a.p95, b.p95),
    mk('p99', P99_FACTOR, a.p99, b.p99),
  ];
  return { rows, overall: rows.every((r) => r.ok) ? 'PASS' : 'FAIL', covered: true, unit };
}

const slaReporter: ReporterSection = {
  id: 'bench-sla',
  title: 'Latency SLA',
  order: 660,
  description: 'Checks ported tail latency against SLA multiples of the original (p95 <= 1.25x, p99 <= 1.5x) and renders a verdict.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    if (!bench) return '_No bench data — run `ta bench` before evaluating the latency SLA._';
    const v = evalSla(bench);
    if (!v.covered) return '_bench.json lacks p95/p99 for both sides — re-run `ta bench` to evaluate the latency SLA._';
    const lines: string[] = [];
    lines.push('### Latency SLA');
    lines.push('');
    lines.push(`Unit \`${v.unit}\` — the ported implementation must keep tail latency within fixed multiples of the original.`);
    lines.push('');
    lines.push('| percentile | SLA | original (ms) | ported (ms) | ratio | verdict |');
    lines.push('| --- | --- | ---: | ---: | ---: | --- |');
    for (const r of v.rows) {
      lines.push(
        `| ${r.label} | <= ${r.factor}x original | ${r.original.toFixed(2)} | ${r.ported.toFixed(2)} | ` +
          `${Number.isFinite(r.ratio) ? r.ratio.toFixed(3) : 'inf'}x | ${r.ok ? 'PASS' : 'FAIL'} |`,
      );
    }
    lines.push('');
    lines.push(`Overall SLA verdict: **${v.overall}**${v.overall === 'FAIL' ? ' — tail latency exceeded the tolerated multiples of the original' : ' — both tail-latency rows within budget'}.`);
    return lines.join('\n');
  },
};

const slaCheck: GateCheck = {
  id: 'bench-latency-sla',
  name: 'Latency SLA (p95 <= 1.25x / p99 <= 1.5x original)',
  severity: 'warn',
  description: 'Gate check failing when the ported implementation exceeds the SLA multiples of the original tail latency.',
  run(gctx: GateContext): CheckResult {
    const bench = fromRecord(gctx.artifacts.bench);
    if (!bench) {
      return { check: 'bench-latency-sla', status: 'skip', severity: 'warn', summary: 'no bench.json — run `ta bench` first', details: [] };
    }
    const v = evalSla(bench);
    if (!v.covered) {
      return { check: 'bench-latency-sla', status: 'skip', severity: 'warn', summary: 'bench.json lacks p95/p99 for both sides', details: [] };
    }
    const details = v.rows.map((r) =>
      `${r.label}: ported ${r.ported.toFixed(2)}ms vs limit ${r.limit.toFixed(2)}ms (${Number.isFinite(r.ratio) ? r.ratio.toFixed(3) : 'inf'}x of original) -> ${r.ok ? 'within' : 'over'} SLA`,
    );
    return {
      check: 'bench-latency-sla',
      status: v.overall === 'PASS' ? 'pass' : 'fail',
      severity: 'warn',
      summary: `p95 <= ${P95_FACTOR}x / p99 <= ${P99_FACTOR}x original — ${v.overall}`,
      details,
    };
  },
};

const m: Module = {
  id: 'bench-latency-sla',
  name: 'Bench Latency SLA',
  category: 'bench',
  description: 'Enforces latency SLAs on the ported code (p95 <= 1.25x, p99 <= 1.5x the original) as both a report section and a gate check.',
  keywords: ['bench', 'sla', 'latency', 'p95', 'p99', 'gate'],
  features: [
    { id: 'bench-latency-sla:sla-rows', name: 'SLA rows', description: 'One row per percentile with SLA limit, original, ported, ratio, and pass/fail verdict rendered in the report.', kind: 'report' },
    { id: 'bench-latency-sla:p95-sla', name: 'p95 SLA', description: 'Ported p95 must stay within 1.25x the original p95; the gate-check twin enforces the same rule during `ta gate`.', kind: 'check' },
    { id: 'bench-latency-sla:p99-sla', name: 'p99 SLA', description: 'Ported p99 must stay within 1.5x the original p99 to absorb acceptable tail jitter while catching blowups.', kind: 'check' },
    { id: 'bench-latency-sla:verdict', name: 'Overall verdict', description: 'PASS only when every SLA row passes; the reporter renders it bold and the gate check fails (warn severity) otherwise.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerReporter(slaReporter);
    ctx.registerCheck(slaCheck);
  },
};

export default m;
