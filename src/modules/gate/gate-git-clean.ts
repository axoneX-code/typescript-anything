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

interface PorcelainRun {
  ran: boolean;
  code: number | null;
  timedOut: boolean;
  lines: string[];
  firstErrLine: string;
}

/** git status --porcelain, normalized into entries (never throws). */
async function porcelain(ctx: GateContext, timeoutMs: number): Promise<PorcelainRun> {
  const out = await ctx.spawn('git', ['status', '--porcelain'], { timeoutMs });
  return {
    ran: out.code === 0 && !out.timedOut,
    code: out.code,
    timedOut: out.timedOut,
    lines: out.stdout.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim().length > 0),
    firstErrLine: out.stderr.split('\n').map((l) => l.trim()).filter((l) => l.length > 0)[0] ?? '',
  };
}

const m: Module = {
  id: 'gate-git-clean',
  name: 'Git Clean Gate',
  category: 'gate',
  description: 'Runs git status --porcelain and warns (never fails) when the working tree is dirty or carries untracked files at gate time.',
  keywords: ['git', 'hygiene', 'working-tree', 'ci'],
  features: [
    { id: 'gate-git-clean:porcelain-run', name: 'Porcelain run', description: 'Spawns git status in porcelain format for machine-parseable, locale-independent output.', kind: 'check' },
    { id: 'gate-git-clean:dirty-warn', name: 'Dirty warn', description: 'A dirty tree produces a warning with the changed-file count, not a gate failure.', kind: 'check' },
    { id: 'gate-git-clean:untracked-count', name: 'Untracked count', description: 'Untracked entries are counted and listed so forgotten files surface before a release.', kind: 'check' },
    { id: 'gate-git-clean:clean-pass', name: 'Clean pass', description: 'An empty porcelain output passes cleanly, proving the gate ran against a committed state.', kind: 'check' },
  ],
  register(ctx) {
    const statusCheck: GateCheck = {
      id: 'gate-git-clean:status',
      name: 'Working tree status',
      severity: 'warn',
      description: 'Warns when the working tree is dirty at gate time; skips when git is unavailable.',
      async run(gctx: GateContext): Promise<CheckResult> {
        const id = 'gate-git-clean:status';
        try {
          const timeoutMs = Math.max(1_000, knob(gctx.config.raw, 'gitStatusTimeoutMs', 15_000));
          const run = await porcelain(gctx, timeoutMs);
          if (run.timedOut) return res(id, 'skip', 'warn', 'git status timed out — treated as skip', []);
          if (!run.ran) {
            return res(id, 'skip', 'warn', `git unavailable or not a repository (exit ${run.code})`, run.firstErrLine.length > 0 ? [run.firstErrLine] : []);
          }
          if (run.lines.length === 0) {
            return res(id, 'pass', 'warn', 'clean working tree — gate ran against a committed state (clean-pass)', []);
          }
          return res(id, 'warn', 'warn', `dirty tree: ${run.lines.length} changed entries — commit before declaring done (dirty-warn, never a failure)`, run.lines.slice(0, 10));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const untrackedCheck: GateCheck = {
      id: 'gate-git-clean:untracked',
      name: 'Untracked files',
      severity: 'warn',
      description: 'Counts untracked files in the porcelain output and lists them for triage.',
      async run(gctx: GateContext): Promise<CheckResult> {
        const id = 'gate-git-clean:untracked';
        try {
          const timeoutMs = Math.max(1_000, knob(gctx.config.raw, 'gitStatusTimeoutMs', 15_000));
          const run = await porcelain(gctx, timeoutMs);
          if (run.timedOut) return res(id, 'skip', 'warn', 'git status timed out — untracked count skipped', []);
          if (!run.ran) return res(id, 'skip', 'warn', 'git unavailable or not a repository — untracked count skipped', []);
          const untracked = run.lines.filter((l) => l.startsWith('?? ')).map((l) => l.slice(3).trim());
          if (untracked.length === 0) {
            return res(id, 'pass', 'warn', 'no untracked files (untracked-count 0)', []);
          }
          return res(id, 'warn', 'warn', `${untracked.length} untracked files — snapshot or ignore them (untracked-count)`, untracked.slice(0, 10));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(statusCheck);
    ctx.registerCheck(untrackedCheck);
  },
};

export default m;
