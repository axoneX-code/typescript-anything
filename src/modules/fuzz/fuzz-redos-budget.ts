import type { CheckResult, Corpus, GateCheck, GateContext, Module, Rng } from '../../types.js';

/**
 * fuzz-redos-budget — regex backtracking budget detector. A miniature
 * backtracking matcher runs quantified pattern descriptors against short
 * adversarial inputs under a hard step budget, so catastrophic patterns
 * abort exactly like a watchdog would timeout a runaway engine. The gate
 * side scans project sources for regex literals whose shape (a quantifier
 * inside a quantified group) is the static ReDoS signature.
 */

type Part =
  | { kind: 'lit'; ch: string; min: number; max: number }
  | { kind: 'grp'; branches: Part[][]; min: number; max: number };

const INF = Number.POSITIVE_INFINITY;

interface Steps { steps: number; budget: number; aborted: boolean; }

function quant(min: number, max: number): string {
  if (min === 0 && max === INF) return '*';
  if (min === 1 && max === INF) return '+';
  if (min === 0 && max === 1) return '?';
  return max === INF ? `{${min},}` : `{${min},${max}}`;
}

function toSource(parts: Part[]): string {
  let s = '';
  for (const p of parts) {
    s += p.kind === 'lit' ? p.ch + quant(p.min, p.max) : `(${p.branches.map((b) => toSource(b)).join('|')})${quant(p.min, p.max)}`;
  }
  return s;
}

/** Match one unit at pos, then continue with k — continuation-passing backtracker. */
function unit(p: Part, pos: number, input: string, st: Steps, k: (np: number) => number | null): number | null {
  st.steps++;
  if (st.aborted || st.steps > st.budget) { st.aborted = true; return null; }
  if (p.kind === 'lit') return pos < input.length && input[pos] === p.ch ? k(pos + 1) : null;
  for (const branch of p.branches) {
    const end = seq(branch, 0, pos, input, st, k);
    if (end !== null || st.aborted) return end;
  }
  return null;
}

/** Match parts[i..], then k at the final position. */
function seq(parts: Part[], i: number, pos: number, input: string, st: Steps, k: (np: number) => number | null): number | null {
  if (st.aborted) return null;
  if (i >= parts.length) return k(pos);
  return rep(parts[i] as Part, 0, pos, input, st, k);
}

/** Match p `done` times so far — greedy extension first, then backtrack to stop. */
function rep(p: Part, done: number, pos: number, input: string, st: Steps, k: (np: number) => number | null): number | null {
  st.steps++;
  if (st.aborted || st.steps > st.budget) { st.aborted = true; return null; }
  if (done < p.max) {
    const r = unit(p, pos, input, st, (np) => (np === pos ? null : rep(p, done + 1, np, input, st, k)));
    if (r !== null || st.aborted) return r;
  }
  return done >= p.min ? k(pos) : null;
}

function runPattern(parts: Part[], anchored: boolean, input: string, budget: number): { matched: boolean; steps: number; aborted: boolean } {
  const st: Steps = { steps: 0, budget, aborted: false };
  const end = seq(parts, 0, 0, input, st, (p) => (anchored ? (p === input.length ? p : null) : p));
  return { matched: end !== null, steps: st.steps, aborted: st.aborted };
}

const redosCorpus: Corpus = {
  id: 'fuzz-redos-budget:patterns',
  name: 'ReDoS pattern shapes',
  category: 'regex',
  description: 'Nested quantifiers, overlapping alternations, and innocent flat patterns with a measured step budget and classification.',
  generate(rng: Rng): unknown {
    const dangerous = rng.bool();
    let parts: Part[];
    if (dangerous) {
      const inner: Part = { kind: 'lit', ch: 'a', min: rng.pick([0, 1]), max: INF };
      let body: Part = rng.bool()
        ? { kind: 'grp', branches: [[inner]], min: 1, max: INF } // (a+)+
        : { kind: 'grp', branches: [[inner], [inner]], min: 0, max: INF }; // (a|a)* overlap
      if (rng.bool()) body = { kind: 'grp', branches: [[body]], min: 1, max: INF }; // depth 3: ((a+)+)+
      parts = [body, { kind: 'lit', ch: rng.bool() ? 'X' : 'b', min: 0, max: 1 }];
    } else {
      parts = [
        { kind: 'lit', ch: 'a', min: rng.int(0, 3), max: rng.int(4, 9) },
        { kind: 'lit', ch: 'b', min: 0, max: INF },
      ];
    }
    const anchored = rng.bool();
    const input = 'a'.repeat(rng.int(6, 13)) + (rng.bool() ? 'X' : '');
    const budget = rng.pick([500, 2_000, 10_000]);
    const run = runPattern(parts, anchored, input, budget);
    const risk = run.aborted ? 'dangerous' : run.steps > 4 * input.length ? 'suspect' : 'safe';
    return {
      source: toSource(parts), input, anchored, budget,
      measuredSteps: run.steps, matched: run.matched, aborted: run.aborted, risk,
      note: run.aborted ? `step budget ${budget} exhausted — backtracking blew past the watchdog` : `completed in ${run.steps} steps`,
    };
  },
};

/** An unboundedly-quantified group that itself contains a quantifier — the classic (a+)+ shape (bounded {n,m} is polynomial, not catastrophic). */
const QUANT_GROUP = /\(((?:\\.|[^()\\])*)\)(?:\+|\*|\{\d+,\})/g;

function nestedQuant(body: string): boolean {
  QUANT_GROUP.lastIndex = 0;
  let mt: RegExpExecArray | null;
  while ((mt = QUANT_GROUP.exec(body)) !== null) {
    if (/[+*{]/.test(mt[1] ?? '')) return true;
    QUANT_GROUP.lastIndex = mt.index + 1; // keep scanning for overlapping groups
  }
  return false;
}

const LITERAL = /\/(?:\\.|[^/\\\n])+\/[gimsuyd]*/g;
const REGEXP_CTOR = /new\s+RegExp\(\s*['"`]([^'"`\n]+)/g;

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

const m: Module = {
  id: 'fuzz-redos-budget',
  name: 'ReDoS Budget Fuzzer',
  category: 'fuzz',
  description: 'Runs adversarial regex shapes through a miniature backtracker with a hard step budget (the timeout guard) and gates project sources on nested-quantifier regex literals, classifying every finding.',
  keywords: ['redos', 'regex', 'backtracking', 'catastrophic', 'budget', 'fuzz'],
  features: [
    { id: 'fuzz-redos-budget:patterns', name: 'Pattern corpus', description: 'Nested quantifiers, overlapping alternations, and flat controls, each with input, anchors, and a declared step budget.', kind: 'corpus' },
    { id: 'fuzz-redos-budget:budget', name: 'Step budget', description: 'Every corpus case declares its step budget; measured steps are recorded next to it so overruns are visible in evidence.', kind: 'utility' },
    { id: 'fuzz-redos-budget:timeout-guard', name: 'Timeout guard', description: 'The mini backtracker aborts the moment steps exceed the budget — the same watchdog a production engine needs, self-tested in the gate.', kind: 'detector' },
    { id: 'fuzz-redos-budget:classify', name: 'Static classify', description: 'Gate check scans source regex literals for a quantifier inside a quantified group and rates each pattern dangerous or safe.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(redosCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-redos-budget: corpus skipped (${err instanceof Error ? err.message : String(err)})`);
    }
    const classifyCheck: GateCheck = {
      id: 'fuzz-redos-budget:classify',
      name: 'Regex risk classification',
      severity: 'warn',
      description: 'Finds regex literals with nested quantifiers in sources and self-tests the timeout guard against a canonical catastrophic shape.',
      run(gctx: GateContext): CheckResult {
        const id = 'fuzz-redos-budget:classify';
        try {
          // Timeout-guard self-test: the canonical (a+)+ shape must abort inside the budget.
          const guard = runPattern([{ kind: 'grp', branches: [[{ kind: 'lit', ch: 'a', min: 1, max: INF }]], min: 1, max: INF }], true, 'a'.repeat(12) + 'X', 1_000);
          if (!guard.aborted) {
            return res(id, 'fail', 'warn', 'timeout guard broken — canonical (a+)+ completed within 1000 steps', [`measured steps: ${guard.steps}`]);
          }
          const files = gctx.listFiles('src', (rel) => /\.(?:ts|js|mjs|cjs)$/.test(rel));
          const hits: string[] = [];
          let literals = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const line of text.split('\n')) {
              const t = line.trim();
              if (t.startsWith('*') || t.startsWith('//') || t.startsWith('/*')) continue; // comments are not regex bodies
              for (const rx of [LITERAL, REGEXP_CTOR]) {
                rx.lastIndex = 0;
                let mt: RegExpExecArray | null;
                while ((mt = rx.exec(line)) !== null) {
                  literals++;
                  const body = mt[1] !== undefined ? mt[1] : mt[0].slice(1, mt[0].lastIndexOf('/'));
                  if (/[[(]|\\[dws]/.test(body) && nestedQuant(body)) {
                    hits.push(`${f}: nested quantifier in /${body.slice(0, 40)}/ — backtracking risk`);
                    break;
                  }
                }
              }
            }
          }
          if (hits.length > 0) {
            return res(id, 'warn', 'warn', `${hits.length} regex literals with nested quantifiers (dangerous shape)`, hits.slice(0, 10));
          }
          return res(id, 'pass', 'warn', `timeout guard verified (aborted at budget) — ${literals} regex literals scanned, 0 dangerous shapes`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(classifyCheck);
    } catch (err) {
      ctx.log.warn(`fuzz-redos-budget: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
