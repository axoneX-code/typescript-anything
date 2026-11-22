import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * ai-verify-hooks — the post-agent verification chain as one gate check:
 * build hook (npm run build), test hook (npm test), and diff hook (replay
 * divergences from the artifacts) each produce a sub-verdict, and the merged
 * verdict decides the check result. Skips are honest, never silent passes.
 */

type SubVerdict = 'pass' | 'fail' | 'skip' | 'warn';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function res(status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check: 'ai-verify-hooks:chain', status, severity: 'error', summary, details };
}

function scripts(gctx: GateContext): { build: boolean; test: boolean } {
  const text = gctx.readFileText('package.json');
  if (text === null) return { build: false, test: false };
  try {
    const doc: unknown = JSON.parse(text);
    if (!isPlainObject(doc)) return { build: false, test: false };
    const scriptsField = doc['scripts'];
    const s = isPlainObject(scriptsField) ? scriptsField : {};
    return { build: typeof s['build'] === 'string' && s['build'] !== '', test: typeof s['test'] === 'string' && s['test'] !== '' };
  } catch {
    return { build: false, test: false };
  }
}

/** Build hook: run the project's own build script when one exists. */
async function buildHook(gctx: GateContext): Promise<{ verdict: SubVerdict; detail: string }> {
  const has = scripts(gctx).build;
  if (!has) return { verdict: 'skip', detail: 'no build script in package.json — build hook skipped' };
  const out = await gctx.spawn('npm', ['run', 'build'], { timeoutMs: 180_000 });
  if (out.timedOut) return { verdict: 'warn', detail: `build timed out after ${Math.round(out.durationMs)}ms` };
  if (out.code === 0) return { verdict: 'pass', detail: `npm run build exit 0 in ${Math.round(out.durationMs)}ms` };
  const firstErr = [...out.stderr.split('\n'), ...out.stdout.split('\n')].filter((l) => l.trim() !== '').slice(0, 3).join(' | ');
  return { verdict: 'fail', detail: `npm run build exit ${out.code}${firstErr !== '' ? ` — ${firstErr}` : ''}` };
}

/** Test hook: run the project's own test script when one exists. */
async function testHook(gctx: GateContext): Promise<{ verdict: SubVerdict; detail: string }> {
  const has = scripts(gctx).test;
  if (!has) return { verdict: 'skip', detail: 'no test script in package.json — test hook skipped' };
  const out = await gctx.spawn('npm', ['test'], { timeoutMs: 300_000 });
  if (out.timedOut) return { verdict: 'warn', detail: `tests timed out after ${Math.round(out.durationMs)}ms` };
  if (out.code === 0) return { verdict: 'pass', detail: `npm test exit 0 in ${Math.round(out.durationMs)}ms` };
  const firstErr = [...out.stderr.split('\n'), ...out.stdout.split('\n')].filter((l) => l.trim() !== '').slice(0, 3).join(' | ');
  return { verdict: 'fail', detail: `npm test exit ${out.code}${firstErr !== '' ? ` — ${firstErr}` : ''}` };
}

/** Diff hook: replay divergences decide the verdict; missing diff is a skip. */
function diffHook(gctx: GateContext): { verdict: SubVerdict; detail: string } {
  const diff = gctx.artifacts.diff;
  if (diff === undefined || diff === null) {
    return { verdict: 'skip', detail: 'no diff artifact — run `ta replay` + `ta diff` for the diff hook to bite' };
  }
  const bad = diff.divergent + diff.errors;
  if (bad > 0) return { verdict: 'fail', detail: `replay diff: ${diff.divergent} divergent + ${diff.errors} error case(s) of ${diff.total}` };
  return { verdict: 'pass', detail: `replay diff: all ${diff.total} case(s) equal` };
}

/** Verdict merge: fail > warn > pass; all-skip means the chain cannot verify. */
function mergeVerdicts(subs: Array<{ verdict: SubVerdict; detail: string }>): CheckResult['status'] {
  if (subs.some((s) => s.verdict === 'fail')) return 'fail';
  if (subs.some((s) => s.verdict === 'warn')) return 'warn';
  if (subs.every((s) => s.verdict === 'skip')) return 'skip';
  return 'pass';
}

const verifyChain: GateCheck = {
  id: 'ai-verify-hooks:chain',
  name: 'Post-agent verify chain',
  severity: 'error',
  description: 'Runs the build hook, test hook, and diff hook after agent porting and merges them into one verdict (fail beats warn beats pass; all-skip is skip).',
  async run(gctx: GateContext): Promise<CheckResult> {
    try {
      const build = await buildHook(gctx);
      const test = await testHook(gctx);
      const diff = diffHook(gctx);
      const subs = [
        { name: 'build', ...build },
        { name: 'test', ...test },
        { name: 'diff', ...diff },
      ];
      const status = mergeVerdicts(subs);
      const details = subs.map((s) => `[${s.name}] ${s.verdict}: ${s.detail}`);
      const counts = { pass: 0, fail: 0, skip: 0, warn: 0 } as Record<SubVerdict, number>;
      for (const s of subs) counts[s.verdict]++;
      const summary = `build=${build.verdict} test=${test.verdict} diff=${diff.verdict} — verdict ${status} (${counts['pass']} pass / ${counts['fail']} fail / ${counts['warn']} warn / ${counts['skip']} skip)`;
      return res(status, summary, details);
    } catch (err) {
      return res('fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
    }
  },
};

const m: Module = {
  id: 'ai-verify-hooks',
  name: 'Verify Hooks',
  category: 'ai',
  description:
    'Post-agent verification chain as a gate check: the project build script, the test script, and the replay diff artifact are each turned into a verdict and merged into one pass/fail/warn/skip result.',
  keywords: ['verify', 'hooks', 'build', 'test', 'diff', 'verdict', 'gate'],
  features: [
    { id: 'ai-verify-hooks:build-hook', name: 'Build hook', description: 'Spawns `npm run build` (180s timeout) when a build script exists; exit != 0 fails the chain and a timeout degrades to warn, absence is an honest skip.', kind: 'check' },
    { id: 'ai-verify-hooks:test-hook', name: 'Test hook', description: 'Spawns `npm test` (300s timeout) when a test script exists, with the same fail/warn/skip policy and a trimmed error line in the details.', kind: 'check' },
    { id: 'ai-verify-hooks:diff-hook', name: 'Diff hook', description: 'Reads the replay diff artifact: any divergent or error case fails, all-equal passes, and a missing artifact is a skip that names the commands to run.', kind: 'check' },
    { id: 'ai-verify-hooks:verdict-merge', name: 'Verdict merge', description: 'Sub-verdicts merge fail > warn > pass (all-skip → skip) with per-hook detail lines and a counts summary in the CheckResult.', kind: 'check' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(verifyChain);
    } catch (err) {
      ctx.log.warn(`ai-verify-hooks: check registration failed: ${String(err)}`);
    }
  },
};

export default m;
