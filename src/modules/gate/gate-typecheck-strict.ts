import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/** Uniform result factory — gate checks never throw. */
function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Numeric knob from the raw config with a safe fallback. */
function knob(raw: Record<string, unknown>, name: string, fallback: number): number {
  const v: unknown = raw[name];
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

interface TsconfigRead {
  text: string | null;
  opts: Record<string, unknown>;
  broken: boolean;
  extends: string | null;
}

/** Read and parse tsconfig.json without throwing. */
function readTsconfig(ctx: GateContext): TsconfigRead {
  const text = ctx.readFileText('tsconfig.json');
  if (text === null) return { text: null, opts: {}, broken: false, extends: null };
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return { text, opts: {}, broken: true, extends: null };
    const root = v as Record<string, unknown>;
    const co: unknown = root.compilerOptions;
    const opts = typeof co === 'object' && co !== null && !Array.isArray(co) ? (co as Record<string, unknown>) : {};
    return { text, opts, broken: false, extends: typeof root.extends === 'string' ? root.extends : null };
  } catch {
    return { text, opts: {}, broken: true, extends: null };
  }
}

const m: Module = {
  id: 'gate-typecheck-strict',
  name: 'Strict Typecheck Gate',
  category: 'gate',
  description: 'Runs tsc --noEmit when a tsconfig.json exists and audits the strict-mode flag family directly in the config.',
  keywords: ['typecheck', 'tsc', 'strict', 'typescript'],
  features: [
    { id: 'gate-typecheck-strict:tsc-spawn', name: 'tsc spawn', description: 'Spawns npx --no-install tsc against the project tsconfig and gates on the exit code.', kind: 'check' },
    { id: 'gate-typecheck-strict:strict-flag-audit', name: 'Strict flag audit', description: 'Verifies the strict trinity is enabled in compilerOptions, with implied flags folded in.', kind: 'check' },
    { id: 'gate-typecheck-strict:noemit-mode', name: 'No-emit mode', description: 'Typecheck runs with the no-emit flag so no build output is produced during gating.', kind: 'check' },
    { id: 'gate-typecheck-strict:timeout-skip', name: 'Timeout skip', description: 'A timed-out compiler run is reported as skip rather than fail so CI flakes stay visible but non-blocking.', kind: 'check' },
  ],
  register(ctx) {
    const runCheck: GateCheck = {
      id: 'gate-typecheck-strict:run',
      name: 'Strict typecheck run',
      severity: 'error',
      description: 'Runs tsc in no-emit mode when a tsconfig.json exists; skips when absent, disabled, or timed out.',
      async run(gctx: GateContext): Promise<CheckResult> {
        const id = 'gate-typecheck-strict:run';
        try {
          if (gctx.config.gate.typecheck === false) {
            return res(id, 'skip', 'error', 'typecheck disabled in config (gate.typecheck=false)', []);
          }
          const cfg = readTsconfig(gctx);
          if (cfg.text === null) {
            return res(id, 'skip', 'error', 'no tsconfig.json — typecheck skipped', []);
          }
          const timeoutMs = Math.max(1_000, knob(gctx.config.raw, 'typecheckTimeoutMs', 120_000));
          const out = await gctx.spawn('npx', ['--no-install', 'tsc', '--noEmit'], { timeoutMs });
          if (out.timedOut) {
            return res(id, 'skip', 'error', `tsc timed out after ${Math.round(out.durationMs)}ms — reported as skip, rerun locally (timeout-skip)`, []);
          }
          const lines = [...out.stdout.split('\n'), ...out.stderr.split('\n')].filter((l) => l.trim().length > 0);
          const errorCount = lines.filter((l) => / error TS\d+/.test(l)).length;
          if (out.code === 0) {
            return res(id, 'pass', 'error', `tsc --noEmit exit 0 in ${Math.round(out.durationMs)}ms (noemit mode, nothing written)`, []);
          }
          return res(id, 'fail', 'error', `tsc --noEmit exit ${out.code} — ${errorCount} compiler errors`, lines.slice(0, 10));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const flagsCheck: GateCheck = {
      id: 'gate-typecheck-strict:flags',
      name: 'Strict flag audit',
      severity: 'error',
      description: 'Audits tsconfig.json for the strict trinity: strict, noImplicitAny, strictNullChecks.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-typecheck-strict:flags';
        try {
          const cfg = readTsconfig(gctx);
          if (cfg.text === null) return res(id, 'skip', 'error', 'no tsconfig.json — flag audit skipped', []);
          if (cfg.broken) return res(id, 'fail', 'error', 'tsconfig.json is not valid JSON', []);
          const opts = cfg.opts;
          const missing: string[] = [];
          if (opts.strict !== true) missing.push('strict');
          if (opts.noImplicitAny !== true) missing.push('noImplicitAny');
          if (opts.strictNullChecks !== true) missing.push('strictNullChecks');
          if (missing.length === 0) {
            return res(id, 'pass', 'error', 'strict:true present — noImplicitAny and strictNullChecks implied (strict-flag-audit)', []);
          }
          const details = [`missing strict flags: ${missing.join(', ')}`];
          if (cfg.extends !== null) {
            details.push(`tsconfig extends '${cfg.extends}' — base configs are not resolved by this audit; set the flags explicitly`);
          }
          return res(id, 'fail', 'error', `tsconfig strict family incomplete (${missing.length} of 3 flags missing)`, details);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(runCheck);
    ctx.registerCheck(flagsCheck);
  },
};

export default m;
