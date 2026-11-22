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

function tsFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) => rel.endsWith('.ts') && !rel.endsWith('.d.ts') && !rel.startsWith('dist/'));
  } catch {
    return [];
  }
}

function lineOf(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** Exported function declarations: name + generics + parameter list opener. */
const EXPORT_FN = /(?:^|\n)[ \t]*export\s+(?:default\s+)?(async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)?(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(/g;

interface FnDecl {
  name: string;
  line: number;
  annotated: boolean | null;
}

/**
 * Heuristic scan: find the parameter list's matching close paren, then look
 * for a colon before the body brace. Overload stubs (ending in a semicolon)
 * are excluded because their signature line carries no body.
 */
function scanExportedFunctions(text: string): FnDecl[] {
  const decls: FnDecl[] = [];
  EXPORT_FN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EXPORT_FN.exec(text)) !== null) {
    const name = m[2] ?? '<default>';
    const openParen = m.index + m[0].length - 1;
    if (text[openParen] !== '(') continue;
    let depth = 0;
    let closeIdx = -1;
    for (let i = openParen; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx === -1) continue;
    let sawColon = false;
    let terminated = false;
    for (let j = closeIdx + 1; j < text.length; j++) {
      const ch = text[j];
      if (ch === '{') break;
      if (ch === ';') {
        terminated = true;
        break;
      }
      if (ch === ':') sawColon = true;
    }
    const declStart = m.index + (m[0].startsWith('\n') ? 1 : 0);
    decls.push({ name, line: lineOf(text, declStart), annotated: terminated ? null : sawColon });
  }
  return decls;
}

const m: Module = {
  id: 'gate-explicit-returns',
  name: 'Explicit Returns Gate',
  category: 'gate',
  description: 'Scans exported function declarations for missing return-type annotations and reports coverage against a configurable floor.',
  keywords: ['returns', 'annotations', 'api', 'typesafety'],
  features: [
    { id: 'gate-explicit-returns:export-return-scan', name: 'Export return scan', description: 'Parses every exported function declaration, matching parameter parens across multiple lines.', kind: 'check' },
    { id: 'gate-explicit-returns:missing-list', name: 'Missing list', description: 'Lists each exported function lacking a return type with its file and declaration line.', kind: 'check' },
    { id: 'gate-explicit-returns:heuristic-line-report', name: 'Heuristic line report', description: 'Reports the declaration line number for every finding so a human can jump straight to it.', kind: 'check' },
    { id: 'gate-explicit-returns:budget-mode', name: 'Budget mode', description: 'A configurable count of missing annotations is tolerated (default 0) before the gate fails.', kind: 'check' },
  ],
  register(ctx) {
    const missingCheck: GateCheck = {
      id: 'gate-explicit-returns:missing',
      name: 'Missing return types',
      severity: 'warn',
      description: 'Fails when more exported functions lack return types than the budget allows.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-explicit-returns:missing';
        try {
          const files = tsFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no TypeScript sources to scan', []);
          const budget = Math.max(0, Math.floor(knob(gctx.config.raw, 'missingReturnBudget', 0)));
          const findings: string[] = [];
          let missing = 0;
          let annotated = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const d of scanExportedFunctions(text)) {
              if (d.annotated === null) continue;
              if (d.annotated) annotated++;
              else {
                missing++;
                findings.push(`${f}:${d.line} export function ${d.name} — no return-type annotation`);
              }
            }
          }
          if (missing > budget) {
            return res(id, 'fail', 'warn', `${missing} exported functions missing return types (budget ${budget})`, findings.slice(0, 10));
          }
          if (missing > 0) {
            return res(id, 'warn', 'warn', `${missing} missing return types — within budget ${budget} (budget mode)`, findings.slice(0, 10));
          }
          return res(id, 'pass', 'warn', `all ${annotated} exported functions carry explicit return types`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const coverageCheck: GateCheck = {
      id: 'gate-explicit-returns:coverage',
      name: 'Return annotation coverage',
      severity: 'warn',
      description: 'Coverage percentage of annotated exported functions against a configurable floor (default 90%).',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-explicit-returns:coverage';
        try {
          const files = tsFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no TypeScript sources to scan', []);
          let annotated = 0;
          let missing = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const d of scanExportedFunctions(text)) {
              if (d.annotated === true) annotated++;
              else if (d.annotated === false) missing++;
            }
          }
          const total = annotated + missing;
          if (total === 0) return res(id, 'skip', 'warn', 'no exported function declarations found', []);
          const pct = (annotated / total) * 100;
          const floor = knob(gctx.config.raw, 'returnCoverageFloor', 90);
          const details = [`annotated ${annotated}/${total} (${pct.toFixed(1)}%), floor ${floor.toFixed(0)}%`];
          if (pct >= floor) return res(id, 'pass', 'warn', `return-type coverage ${pct.toFixed(1)}% (floor ${floor.toFixed(0)}%)`, details);
          return res(id, 'warn', 'warn', `return-type coverage ${pct.toFixed(1)}% below floor ${floor.toFixed(0)}%`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(missingCheck);
    ctx.registerCheck(coverageCheck);
  },
};

export default m;
