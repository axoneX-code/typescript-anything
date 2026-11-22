import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function lineOf(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** JS/TS sources (dist and declaration files excluded). */
function codeFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) =>
      /\.(?:ts|js|mjs|cjs)$/.test(rel) && !rel.endsWith('.d.ts') && !rel.startsWith('dist/'));
  } catch {
    return [];
  }
}

/** Dynamic code execution patterns; regex literals so this module never flags itself. */
const EVAL_CALL = /\beval\s*\(/g;
const FUNCTION_CTOR = /\bnew\s+Function\s*\(/g;
const TIMER_STRING = /\bset(?:Timeout|Interval)\s*\(\s*['"]/g;
const VM_RUN = /\brunIn(?:Context|ThisContext|NewContext)\s*\(/g;
const VM_IMPORT = /\bfrom\s+['"]node:vm['"]|require\s*\(\s*['"](?:node:)?vm['"]\s*\)/g;

const m: Module = {
  id: 'gate-forbid-eval',
  name: 'Forbid Eval Gate',
  category: 'gate',
  description: 'Hard error on any dynamic code execution vector: direct eval, Function constructors, string-argument timers, and vm-context execution.',
  keywords: ['eval', 'security', 'rce', 'dynamic-code'],
  features: [
    { id: 'gate-forbid-eval:eval-scan', name: 'Eval scan', description: 'Any direct eval invocation fails the gate immediately; there is no budget for it.', kind: 'check' },
    { id: 'gate-forbid-eval:function-ctor', name: 'Function constructor', description: 'Building functions from strings at runtime is flagged as equivalent to eval.', kind: 'check' },
    { id: 'gate-forbid-eval:string-timeout', name: 'String timers', description: 'Passing a string to a timer function compiles it as code — detected and blocked.', kind: 'check' },
    { id: 'gate-forbid-eval:vm-run', name: 'vm run', description: 'Execution via the vm module contexts is flagged, and any vm import is noted for review.', kind: 'check' },
  ],
  register(ctx) {
    const directCheck: GateCheck = {
      id: 'gate-forbid-eval:direct',
      name: 'Direct dynamic execution',
      severity: 'error',
      description: 'Detects direct eval calls and Function-constructor usage in project sources.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-forbid-eval:direct';
        try {
          const files = codeFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no JS/TS sources to scan', []);
          const findings: string[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind } of [
              { re: EVAL_CALL, kind: 'eval invocation (eval-scan)' },
              { re: FUNCTION_CTOR, kind: 'Function constructor (function-ctor)' },
            ] as const) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                findings.push(`${f}:${lineOf(text, m.index)} ${kind}`);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'fail', 'error', `${findings.length} dynamic code execution sites — forbidden (severity error)`, findings.slice(0, 12));
          }
          return res(id, 'pass', 'error', `no direct eval or Function-constructor usage across ${files.length} files`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const indirectCheck: GateCheck = {
      id: 'gate-forbid-eval:indirect',
      name: 'Indirect dynamic execution',
      severity: 'error',
      description: 'Detects string-argument timers and vm-context execution; notes vm imports for review.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-forbid-eval:indirect';
        try {
          const files = codeFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no JS/TS sources to scan', []);
          const findings: string[] = [];
          const notes: string[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind, hard } of [
              { re: TIMER_STRING, kind: 'string-argument timer (string-timeout)', hard: true },
              { re: VM_RUN, kind: 'vm-context execution (vm-run)', hard: true },
              { re: VM_IMPORT, kind: 'vm module import (vm-run)', hard: false },
            ] as const) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                const line = `${f}:${lineOf(text, m.index)} ${kind}`;
                if (hard) findings.push(line);
                else notes.push(line);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'fail', 'error', `${findings.length} indirect dynamic execution sites — forbidden`, [...findings.slice(0, 12), ...notes.slice(0, 5)]);
          }
          return res(id, 'pass', 'error', `no string timers or vm execution across ${files.length} files`, notes.slice(0, 5));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(directCheck);
    ctx.registerCheck(indirectCheck);
  },
};

export default m;
