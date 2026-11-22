import type { Case, Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * ai-token-budget — a `ta report` section that estimates the token cost of
 * the recorded evidence per unit, applies the configured per-unit budget cap
 * (aiTokenBudget, default 8192), truncates oversized case payloads for
 * display, and names the units an agent should split or re-record.
 */

interface UnitBudget { unit: string; tokens: number; cases: number; biggest: number; over: boolean }

const DEFAULT_CAP = 8_192;
const PREVIEW = 96;

/** chars/4 + lines/8 — the standard cheap token estimate, JSON-safe. */
function estimateTokens(value: unknown): number {
  let text: string;
  try {
    text = JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  return Math.ceil(text.length / 4) + Math.ceil(text.split('\n').length / 8);
}

function truncate(text: string): string {
  return text.length > PREVIEW ? `${text.slice(0, PREVIEW)}…[truncated ${text.length - PREVIEW} chars]` : text;
}

function perUnitBudgets(cases: Case[]): UnitBudget[] {
  const acc = new Map<string, { tokens: number; cases: number; biggest: number }>();
  for (const c of cases) {
    const entry = acc.get(c.unit) ?? { tokens: 0, cases: 0, biggest: 0 };
    entry.cases++;
    const caseTokens = estimateTokens({ input: c.input, output: c.output, error: c.error });
    entry.tokens += caseTokens;
    entry.biggest = Math.max(entry.biggest, caseTokens);
    acc.set(c.unit, entry);
  }
  return [...acc.entries()].map(([unit, e]) => ({ unit, tokens: e.tokens, cases: e.cases, biggest: e.biggest, over: false }));
}

function capFrom(raw: Record<string, unknown>): number {
  const v: unknown = raw['aiTokenBudget'];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : DEFAULT_CAP;
}

const budgetSection: ReporterSection = {
  id: 'ai-token-budget:section',
  title: 'AI Token Budget',
  order: 7000,
  description: 'Estimated token cost of the recorded evidence per unit against the configured cap, with truncated previews for oversized units.',
  render(ctx: ReportContext): string {
    const cases = ctx.artifacts.cases ?? [];
    if (cases.length === 0) {
      return '## AI token budget\n\n_No recorded cases — `ta record` first, then the budget can be estimated._';
    }
    const cap = capFrom(ctx.config.raw);
    const budgets = perUnitBudgets(cases).map((b) => ({ ...b, over: b.tokens > cap }));
    budgets.sort((a, b) => b.tokens - a.tokens);
    const total = budgets.reduce((n, b) => n + b.tokens, 0);
    const over = budgets.filter((b) => b.over);
    const lines = [
      `## AI token budget — ${total.toLocaleString('en-US')} est. tokens across ${budgets.length} unit(s)`,
      `- cap: ${cap.toLocaleString('en-US')} tokens/unit (config \`aiTokenBudget\`, default ${DEFAULT_CAP})`,
      `- units over cap: ${over.length}${over.length > 0 ? ` — ${over.map((b) => b.unit).join(', ')}` : ''}`,
      '',
      '| unit | est. tokens | cases | biggest case | over cap |',
      '| --- | ---: | ---: | ---: | :---: |',
    ];
    for (const b of budgets.slice(0, 15)) {
      lines.push(`| ${b.unit} | ${b.tokens.toLocaleString('en-US')} | ${b.cases} | ${b.biggest.toLocaleString('en-US')} | ${b.over ? 'yes' : 'no'} |`);
    }
    for (const b of over.slice(0, 5)) {
      const heaviest = cases.filter((c) => c.unit === b.unit).map((c) => ({ unit: c.unit, json: JSON.stringify({ input: c.input, output: c.output }) }))
        .sort((a, z) => z.json.length - a.json.length)[0];
      lines.push('', `- over-cap preview \`${b.unit}\` (biggest case, truncated): \`${truncate(heaviest?.json ?? '')}\``);
    }
    if (over.length > 0) {
      lines.push('', `- recommendation: split or re-record the over-cap unit(s) with \`ta record\` sampling; an envelope built by \`ta agents\` cannot fit ${cap.toLocaleString('en-US')} tokens otherwise.`);
    }
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'ai-token-budget',
  name: 'Token Budget',
  category: 'ai',
  description:
    'Estimates and caps the token cost of the recorded evidence: a `ta report` section scores every unit against the configured per-unit budget, truncates oversized previews, and names the units to split or re-record.',
  keywords: ['tokens', 'budget', 'estimate', 'truncate', 'report', 'cap'],
  features: [
    { id: 'ai-token-budget:estimate', name: 'Estimate', description: 'Per-case token estimate (chars/4 + lines/8 over the JSON-serialized input/output/error, JSON-safe with a string fallback) aggregated per unit with the biggest single case.', kind: 'utility' },
    { id: 'ai-token-budget:budget-cap', name: 'Budget cap', description: 'The per-unit cap comes from config aiTokenBudget (default 8192) and every unit is flagged over/under it in the report table.', kind: 'policy' },
    { id: 'ai-token-budget:truncate-preview', name: 'Truncate preview', description: 'Over-cap units get the heaviest case shown as a 96-character truncated preview with an explicit truncation marker, never a full dump.', kind: 'utility' },
    { id: 'ai-token-budget:report-section', name: 'Report section', description: 'The `ta report` markdown section renders the ranked token table, the over-cap list, and a concrete split-or-re-record recommendation.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(budgetSection);
    } catch (err) {
      ctx.log.warn(`ai-token-budget: reporter registration failed: ${String(err)}`);
    }
  },
};

export default m;
