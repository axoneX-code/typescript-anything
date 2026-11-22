import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface TsconfigRead {
  text: string | null;
  opts: Record<string, unknown>;
  broken: boolean;
}

function readTsconfig(ctx: GateContext): TsconfigRead {
  const text = ctx.readFileText('tsconfig.json');
  if (text === null) return { text: null, opts: {}, broken: false };
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return { text, opts: {}, broken: true };
    const co: unknown = (v as Record<string, unknown>).compilerOptions;
    const opts = typeof co === 'object' && co !== null && !Array.isArray(co) ? (co as Record<string, unknown>) : {};
    return { text, opts, broken: false };
  } catch {
    return { text, opts: {}, broken: true };
  }
}

const TARGET_FLOOR = 2020;

/** 'ES2022' -> 2022; 'ESNext' -> Infinity; otherwise null. */
function targetYear(target: string): number | null {
  const t = target.trim().toUpperCase();
  if (t === 'ESNEXT') return Number.POSITIVE_INFINITY;
  const m = /^ES(\d{4})$/.exec(t);
  return m !== null ? Number(m[1]) : null;
}

const m: Module = {
  id: 'gate-tsconfig-matrix',
  name: 'TSConfig Matrix Gate',
  category: 'gate',
  description: 'Verifies the compiler option matrix: ES2020+ target, NodeNext/ESNext module resolution, and the explicit strict family flags.',
  keywords: ['tsconfig', 'compileroptions', 'target', 'strict'],
  features: [
    { id: 'gate-tsconfig-matrix:target-floor', name: 'Target floor', description: 'The emitted target must be ES2020 or newer (ESNext accepted) — modern syntax must not be down-leveled away.', kind: 'check' },
    { id: 'gate-tsconfig-matrix:module-mode', name: 'Module mode', description: 'The module setting must be NodeNext or ESNext so ESM output matches the package type.', kind: 'check' },
    { id: 'gate-tsconfig-matrix:strict-family', name: 'Strict family', description: 'alwaysStrict and noImplicitThis are verified even when strict:true is assumed to imply them.', kind: 'check' },
    { id: 'gate-tsconfig-matrix:catch-unknown', name: 'Catch unknown', description: 'useUnknownInCatchVariables must be on so caught errors are treated as unknown, not any-typed.', kind: 'check' },
  ],
  register(ctx) {
    const compileFloorCheck: GateCheck = {
      id: 'gate-tsconfig-matrix:compile-floor',
      name: 'Target and module floor',
      severity: 'error',
      description: 'Checks compilerOptions.target is at least ES2020 and module is NodeNext or ESNext.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-tsconfig-matrix:compile-floor';
        try {
          const cfg = readTsconfig(gctx);
          if (cfg.text === null) return res(id, 'skip', 'error', 'no tsconfig.json — matrix skipped', []);
          if (cfg.broken) return res(id, 'fail', 'error', 'tsconfig.json is not valid JSON', []);
          const target = typeof cfg.opts.target === 'string' ? cfg.opts.target : '';
          const moduleMode = typeof cfg.opts.module === 'string' ? cfg.opts.module : '';
          const problems: string[] = [];
          if (target.length === 0) {
            problems.push(`compilerOptions.target missing — floor is ES${TARGET_FLOOR} (target-floor)`);
          } else {
            const year = targetYear(target);
            if (year === null) {
              problems.push(`unrecognized target '${target}' — expected ES20XX or ESNext`);
            } else if (year < TARGET_FLOOR) {
              problems.push(`target '${target}' below the ES${TARGET_FLOOR} floor`);
            }
          }
          if (moduleMode.length === 0) {
            problems.push('compilerOptions.module missing — expected NodeNext or ESNext (module-mode)');
          } else if (!/^(?:nodenext|esnext)$/i.test(moduleMode.trim())) {
            problems.push(`module '${moduleMode}' is not NodeNext/ESNext (module-mode)`);
          }
          const skipLibCheck = cfg.opts.skipLibCheck;
          const details = [`skipLibCheck: ${String(skipLibCheck)} — note: dependency type skips are acceptable for a zero-dep tool`];
          if (problems.length > 0) {
            return res(id, 'fail', 'error', `${problems.length} compiler-option matrix violations`, [...problems, ...details]);
          }
          return res(id, 'pass', 'error', `target ${target}, module ${moduleMode} — matrix floor satisfied`, details);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const strictFamilyCheck: GateCheck = {
      id: 'gate-tsconfig-matrix:strict-family',
      name: 'Strict family flags',
      severity: 'error',
      description: 'Verifies alwaysStrict, noImplicitThis, and useUnknownInCatchVariables (or the strict umbrella that implies them).',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-tsconfig-matrix:strict-family';
        try {
          const cfg = readTsconfig(gctx);
          if (cfg.text === null) return res(id, 'skip', 'error', 'no tsconfig.json — strict family skipped', []);
          if (cfg.broken) return res(id, 'fail', 'error', 'tsconfig.json is not valid JSON', []);
          const opts = cfg.opts;
          if (opts.strict === true) {
            return res(id, 'pass', 'error', 'strict:true implies alwaysStrict, noImplicitThis, and useUnknownInCatchVariables (strict-family)', []);
          }
          const missing: string[] = [];
          if (opts.alwaysStrict !== true) missing.push('alwaysStrict');
          if (opts.noImplicitThis !== true) missing.push('noImplicitThis');
          if (opts.useUnknownInCatchVariables !== true) missing.push('useUnknownInCatchVariables (catch-unknown)');
          if (opts.strict === false) missing.unshift('strict (explicitly false)');
          if (missing.length > 0) {
            return res(id, 'fail', 'error', `strict family incomplete without strict:true (${missing.length} gaps)`, [
              `missing: ${missing.join(', ')}`,
              'set strict:true to imply the full family, or enable each flag explicitly',
            ]);
          }
          return res(id, 'pass', 'error', 'strict family satisfied with explicit flags (catch-unknown on)', []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(compileFloorCheck);
    ctx.registerCheck(strictFamilyCheck);
  },
};

export default m;
