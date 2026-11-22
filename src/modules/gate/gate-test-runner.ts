import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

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

/** First test directory that actually contains files ('test' preferred over 'tests'). */
function findTestDir(ctx: GateContext): { dir: 'test' | 'tests'; files: string[] } | null {
  for (const dir of ['test', 'tests'] as const) {
    try {
      const files = ctx.listFiles(dir, (rel) => /\.(?:[cm]?[jt]s)$/.test(rel));
      if (files.length > 0) return { dir, files };
    } catch {
      /* unreadable directory — try the next candidate */
    }
  }
  return null;
}

/** Failure excerpt from node --test TAP output: failing test names first, raw lines as fallback. */
function failureExcerpt(stdout: string, stderr: string): string[] {
  const names: string[] = [];
  for (const line of stdout.split('\n')) {
    const m = /^not ok \d+ - (.+)$/.exec(line.trim());
    if (m) names.push(`fail: ${m[1]}`);
    else if (/^# (?:fail|pass) \d+/.test(line.trim())) names.push(line.trim());
  }
  if (names.length > 0) return names.slice(0, 8);
  return [...stderr.split('\n'), ...stdout.split('\n')]
    .filter((l) => l.trim().length > 0 && !/^# (?:tests|suites|pass|cancelled|skipped|todo)/.test(l.trim()))
    .slice(0, 8);
}

const m: Module = {
  id: 'gate-test-runner',
  name: 'Test Runner Gate',
  category: 'gate',
  description: 'Runs the Node built-in test runner against the test directory and summarizes failures from its TAP output.',
  keywords: ['test', 'node-test', 'tap', 'ci'],
  features: [
    { id: 'gate-test-runner:node-test-run', name: 'node --test run', description: 'Spawns node --test over the discovered test directory using the built-in runner, no test framework required.', kind: 'check' },
    { id: 'gate-test-runner:test-skip-clean', name: 'Clean skip', description: 'When no test directory exists the check skips cleanly instead of failing on a missing layout.', kind: 'check' },
    { id: 'gate-test-runner:failure-excerpt', name: 'Failure excerpt', description: 'Extracts failing test names from TAP output so the gate report is actionable without re-running locally.', kind: 'check' },
    { id: 'gate-test-runner:exit-code-gate', name: 'Exit code gate', description: 'The runner exit code is the gate verdict: zero passes, nonzero fails, timeout reported distinctly.', kind: 'check' },
  ],
  register(ctx) {
    const runCheck: GateCheck = {
      id: 'gate-test-runner:run',
      name: 'node --test run',
      severity: 'error',
      description: 'Runs node --test over the project test directory and gates on the exit code.',
      async run(gctx: GateContext): Promise<CheckResult> {
        const id = 'gate-test-runner:run';
        try {
          if (gctx.config.gate.tests === false) {
            return res(id, 'skip', 'error', 'tests disabled in config (gate.tests=false)', []);
          }
          const found = findTestDir(gctx);
          if (found === null) {
            return res(id, 'skip', 'error', 'no test/ or tests/ directory — skipped cleanly (test-skip-clean)', []);
          }
          const timeoutMs = Math.max(1_000, knob(gctx.config.raw, 'testTimeoutMs', 120_000));
          const out = await gctx.spawn('node', ['--test', `${found.dir}/`], { timeoutMs });
          if (out.timedOut) {
            return res(id, 'fail', 'error', `node --test ${found.dir}/ timed out after ${Math.round(out.durationMs)}ms`, []);
          }
          if (out.code === 0) {
            return res(id, 'pass', 'error', `node --test ${found.dir}/ exit 0 across ${found.files.length} test files`, []);
          }
          return res(id, 'fail', 'error', `node --test ${found.dir}/ exit ${out.code} — failing tests below (exit-code-gate)`, failureExcerpt(out.stdout, out.stderr));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const inventoryCheck: GateCheck = {
      id: 'gate-test-runner:inventory',
      name: 'Test inventory',
      severity: 'warn',
      description: 'Counts every discoverable test file (test/tests directories plus *.test.* / *.spec.* anywhere).',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-test-runner:inventory';
        try {
          let files: string[] = [];
          try {
            files = gctx.listFiles('.', (rel) =>
              !rel.startsWith('dist/') &&
              ((/(?:^|\/)(?:test|tests)\//.test(rel) && /\.(?:[cm]?[jt]s)$/.test(rel)) || /\.(?:test|spec)\.[cm]?[jt]s$/.test(rel)));
          } catch {
            files = [];
          }
          if (files.length === 0) {
            return res(id, 'warn', 'warn', 'no test files found anywhere — the exit-code gate has nothing to run', []);
          }
          return res(id, 'pass', 'warn', `${files.length} test files discovered`, files.slice(0, 10));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(runCheck);
    ctx.registerCheck(inventoryCheck);
  },
};

export default m;
