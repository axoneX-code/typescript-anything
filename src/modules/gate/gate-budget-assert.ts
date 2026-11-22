import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-budget-assert — assert declared budgets. Reads budget numbers
 * from config (raw.budgets) over built-in defaults, measures the real
 * actuals (runtime dependency count, module file count, source bytes and
 * files), fails with an explicit overage message when a limit is blown,
 * and trends the actuals against the previous gate report's own summary
 * line so growth is visible run over run.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

const DEFAULT_BUDGETS: Readonly<Record<string, number>> = {
  deps: 0, // this package is zero-dependency by design — any runtime dep is an overage
  modules: 500,
  'src-bytes': 5_000_000,
  'src-files': 1_000,
};

function declaredBudgets(raw: Record<string, unknown>): Record<string, number> {
  const out: Record<string, number> = { ...DEFAULT_BUDGETS };
  const v: unknown = raw.budgets;
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (typeof val === 'number' && Number.isFinite(val) && val >= 0) out[k] = val;
    }
  }
  return out;
}

function depCount(pkg: Record<string, unknown> | null): number {
  if (pkg === null) return 0;
  const deps = pkg.dependencies;
  return typeof deps === 'object' && deps !== null && !Array.isArray(deps) ? Object.keys(deps).length : 0;
}

function parsePkg(gctx: GateContext): Record<string, unknown> | null {
  const text = gctx.readFileText('package.json');
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Actuals for every budget key the gate knows how to measure. */
function measure(gctx: GateContext): Record<string, number> {
  const srcFiles = gctx.listFiles('src', (rel) => /\.(?:ts|js|mjs|cjs)$/.test(rel));
  const moduleFiles = gctx.listFiles('src/modules', (rel) => /\.ts$/.test(rel));
  let bytes = 0;
  for (const f of srcFiles) {
    const text = gctx.readFileText(f);
    if (text !== null) bytes += text.length;
  }
  return { deps: depCount(parsePkg(gctx)), modules: moduleFiles.length, 'src-bytes': bytes, 'src-files': srcFiles.length };
}

const m: Module = {
  id: 'gate-budget-assert',
  name: 'Budget Assert Gate',
  category: 'gate',
  description: 'Asserts declared budgets (deps, modules, src-bytes, src-files) against measured actuals, fails with explicit overage messages, and trends growth against the previous gate report.',
  keywords: ['budget', 'assert', 'limits', 'trend', 'gate'],
  features: [
    { id: 'gate-budget-assert:budget-discovery', name: 'Budget discovery', description: 'Merges raw config budgets over built-in defaults (deps 0 for the zero-dependency policy, modules, src-bytes, src-files).', kind: 'policy' },
    { id: 'gate-budget-assert:evaluate', name: 'Evaluate actuals', description: 'Measures real numbers: runtime deps from package.json, module files, source bytes, and source files from the tree.', kind: 'check' },
    { id: 'gate-budget-assert:fail-clear', name: 'Fail clear', description: 'Every overage reports name, actual, limit, and overrun percentage — never a bare boolean failure.', kind: 'check' },
    { id: 'gate-budget-assert:trend', name: 'Trend baseline', description: 'Parses the previous gate report summary for past actuals and reports per-budget growth since the last run.', kind: 'check' },
  ],
  register(ctx) {
    const budgetCheck: GateCheck = {
      id: 'gate-budget-assert:run',
      name: 'Budget assertion run',
      severity: 'error',
      description: 'Evaluates declared budgets against measured actuals and trends against the previous gate report.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-budget-assert:run';
        try {
          const budgets = declaredBudgets(gctx.config.raw);
          const actuals = measure(gctx);
          const details: string[] = [];
          const overages: string[] = [];
          for (const key of Object.keys(budgets)) {
            const limit = budgets[key] as number;
            const actual = actuals[key] ?? 0;
            const head = `${key}: ${actual}/${limit}`;
            if (actual > limit) {
              const pct = ((actual - limit) / Math.max(1, limit) * 100).toFixed(1);
              overages.push(`${head} OVER by ${actual - limit} (+${pct}%) — fix or raise the budget explicitly (fail-clear)`);
            } else {
              details.push(`${head} OK (${limit - actual} headroom)`);
            }
          }
          // trend: read the previous gate report and re-parse our own summary actuals
          const prevPath = `${gctx.config.artifactsDir.replace(/\/+$/, '')}/gate.json`;
          const prevText = gctx.readFileText(prevPath);
          if (prevText !== null) {
            try {
              const prev = JSON.parse(prevText) as { checks?: Array<{ check?: string; summary?: string }> };
              const mine = (prev.checks ?? []).find((c) => c.check === id);
              if (mine && mine.summary) {
                const re = /([a-z][\w-]*)=(\d+)\//g;
                let m2: RegExpExecArray | null;
                let trends = 0;
                while ((m2 = re.exec(mine.summary)) !== null) {
                  const key = m2[1] as string;
                  const before = Number(m2[2]);
                  const now = actuals[key] ?? 0;
                  if (now !== before) {
                    details.push(`trend ${key}: ${before} → ${now} (${now > before ? '+' : ''}${now - before})`);
                    trends++;
                  }
                }
                if (trends === 0) details.push('trend: no change since previous gate run');
              } else {
                details.push('trend: previous gate report has no budget assertion — baseline unavailable');
              }
            } catch {
              details.push(`trend: previous report at ${prevPath} is not readable JSON — baseline ignored`);
            }
          } else {
            details.push(`trend: no previous report at ${prevPath} — first run, baseline unavailable`);
          }
          const summary = `actuals deps=${actuals.deps ?? 0}/ modules=${actuals.modules ?? 0}/ src-bytes=${actuals['src-bytes'] ?? 0}/ src-files=${actuals['src-files'] ?? 0}/ (${Object.keys(budgets).length} budgets)`;
          if (overages.length > 0) {
            return res(id, 'fail', 'error', `${overages.length} of ${Object.keys(budgets).length} budgets exceeded`, [...overages, ...details].slice(0, 12));
          }
          return res(id, 'pass', 'error', summary, details.slice(0, 12));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(budgetCheck);
    } catch (err) {
      ctx.log.warn(`gate-budget-assert: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
