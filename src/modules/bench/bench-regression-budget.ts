import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { readJson } from '../../util.js';

type Side = { name: string; perOpMs: number };
type BenchFile = { unit?: string; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const DEFAULT_TOLERANCE = 1.15;

const budgetReporter: ReporterSection = {
  id: 'bench-budget',
  title: 'Performance budget',
  order: 640,
  description: 'Checks the ported slowdown against a configurable budget (.ta/bench-budget.json, default 1.15x) and renders a verdict.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b) return '_No bench data — run `ta bench` before checking the performance budget._';
    const budgetRaw = await readJson(path.join(rctx.config.artifactsDir, 'bench-budget.json'));
    const rawTolerance = (budgetRaw as { slowdownTolerance?: unknown } | null)?.slowdownTolerance;
    const tolerance = typeof rawTolerance === 'number' && Number.isFinite(rawTolerance) && rawTolerance > 0
      ? rawTolerance
      : DEFAULT_TOLERANCE;
    const source = typeof rawTolerance === 'number' ? '.ta/bench-budget.json' : 'default';
    const perA = typeof a.perOpMs === 'number' ? a.perOpMs : 0;
    const perB = typeof b.perOpMs === 'number' ? b.perOpMs : 0;
    const slowdown = perA > 0 ? perB / perA : perB === 0 ? 1 : Infinity;
    const verdict = slowdown <= tolerance ? 'PASS' : 'REGRESS';
    const lines: string[] = [];
    lines.push('### Performance budget');
    lines.push('');
    lines.push('| impl | per-op |');
    lines.push('| --- | ---: |');
    lines.push(`| ${a.name} | ${(perA * 1000).toFixed(2)}us |`);
    lines.push(`| ${b.name} | ${(perB * 1000).toFixed(2)}us |`);
    lines.push('');
    lines.push(`- slowdown tolerance: **${tolerance}x** (${source})`);
    lines.push(`- measured ported slowdown: **${Number.isFinite(slowdown) ? slowdown.toFixed(3) : 'inf'}x** (original -> ported per-op)`);
    if (verdict === 'PASS') {
      lines.push(`- **VERDICT: PASS** — the ported slowdown is within the ${tolerance}x budget.`);
    } else {
      lines.push(`- **VERDICT: REGRESS** — the ported implementation is ${Number.isFinite(slowdown) ? slowdown.toFixed(3) : 'inf'}x slower than the original, over the ${tolerance}x budget.`);
    }
    lines.push(`- budget override: write \`{"slowdownTolerance": <x>}\` to \`.ta/bench-budget.json\` and re-run \`ta report\`.`);
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'bench-regression-budget',
  name: 'Bench Regression Budget',
  category: 'bench',
  description: 'Compares the measured ported slowdown against a budget tolerance (default 1.15x, overridable via bench-budget.json) and renders a PASS/REGRESS verdict.',
  keywords: ['bench', 'budget', 'regression', 'slowdown', 'tolerance', 'policy'],
  features: [
    { id: 'bench-regression-budget:budget-check', name: 'Budget check', description: 'Reads bench.json, computes the ported/original per-op slowdown, and compares it against the configured budget every report run.', kind: 'policy' },
    { id: 'bench-regression-budget:slowdown-tolerance', name: 'Slowdown tolerance', description: 'Default tolerance of 1.15x accepts the ported code being up to 15% slower per op before flagging.', kind: 'policy' },
    { id: 'bench-regression-budget:verdict-render', name: 'Verdict rendering', description: 'Renders a bold PASS or REGRESS verdict line with the measured slowdown and the budget numbers behind it.', kind: 'report' },
    { id: 'bench-regression-budget:budget-override', name: 'Budget override', description: 'Creating .ta/bench-budget.json with {"slowdownTolerance": x} overrides the default; invalid values fall back with a source annotation.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerReporter(budgetReporter);
  },
};

export default m;
