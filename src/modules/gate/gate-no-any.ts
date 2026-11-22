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

/** TypeScript sources under the project root (dist, declarations excluded). */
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

/** The three textual escape hatches back to dynamic typing (patterns are written so this module never flags itself). */
const ANY_PATTERNS: ReadonlyArray<{ re: RegExp; kind: string }> = [
  { re: /:\s*any\b(?!-)/g, kind: 'colon-any' },
  { re: /\bas\s+any\b/g, kind: 'as-any cast' },
  { re: /<an[y]>/g, kind: 'angle-any cast' },
];

interface FileTally {
  file: string;
  count: number;
  kinds: string[];
  lines: number[];
}

function scanFile(file: string, text: string): FileTally {
  const lines: number[] = [];
  const kinds = new Set<string>();
  for (const { re, kind } of ANY_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      lines.push(lineOf(text, m.index));
      kinds.add(kind);
    }
  }
  lines.sort((a, b) => a - b);
  return { file, count: lines.length, kinds: [...kinds], lines };
}

const m: Module = {
  id: 'gate-no-any',
  name: 'No-Any Gate',
  category: 'gate',
  description: 'Textual scan for the three escape hatches back to dynamic typing, enforced with a per-file budget and a project-wide zero target.',
  keywords: ['any', 'strictness', 'lint', 'typesafety'],
  features: [
    { id: 'gate-no-any:any-budget', name: 'Per-file budget', description: 'Each file gets a configurable occurrence budget (default 0); files over budget fail the gate.', kind: 'check' },
    { id: 'gate-no-any:as-any-detect', name: 'Cast detection', description: 'Detects casts that silently strip type checking, alongside colon-position and angle-bracket usage.', kind: 'check' },
    { id: 'gate-no-any:per-file-report', name: 'Per-file report', description: 'Every offender is listed with file, kind, and the first offending line numbers.', kind: 'check' },
    { id: 'gate-no-any:zero-target', name: 'Zero target', description: 'Project-wide totals are tracked so the long-run target of zero usage is visible in every gate run.', kind: 'check' },
  ],
  register(ctx) {
    const scanCheck: GateCheck = {
      id: 'gate-no-any:scan',
      name: 'Any-usage budget scan',
      severity: 'error',
      description: 'Flags TypeScript files exceeding the per-file any-usage budget.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-no-any:scan';
        try {
          const files = tsFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no TypeScript sources to scan', []);
          const budget = Math.max(0, Math.floor(knob(gctx.config.raw, 'noAnyBudget', 0)));
          const tallies: FileTally[] = [];
          let total = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            const tally = scanFile(f, text);
            total += tally.count;
            if (tally.count > budget) tallies.push(tally);
          }
          if (tallies.length > 0) {
            const details = tallies.slice(0, 10).map((t) =>
              `${t.file}: ${t.count} occurrences (${t.kinds.join(', ')}) at lines ${t.lines.slice(0, 5).join(', ')} — budget ${budget}`);
            return res(id, 'fail', 'error', `${tallies.length} of ${files.length} files exceed the per-file budget of ${budget}`, details);
          }
          return res(id, 'pass', 'error', `0 files over budget (${total} occurrences across ${files.length} files, budget ${budget})`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const zeroCheck: GateCheck = {
      id: 'gate-no-any:zero-target',
      name: 'Zero-any target',
      severity: 'warn',
      description: 'Reports project-wide totals; a nonzero total keeps the zero target visible as a warning.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-no-any:zero-target';
        try {
          const files = tsFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no TypeScript sources to scan', []);
          const tallies: FileTally[] = [];
          let total = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            const tally = scanFile(f, text);
            total += tally.count;
            if (tally.count > 0) tallies.push(tally);
          }
          if (total === 0) {
            return res(id, 'pass', 'warn', `zero occurrences across ${files.length} files — zero target met`, []);
          }
          tallies.sort((a, b) => b.count - a.count);
          const details = tallies.slice(0, 3).map((t) => `${t.file}: ${t.count} occurrences (${t.kinds.join(', ')})`);
          return res(id, 'warn', 'warn', `${total} occurrences across ${tallies.length} files — zero target not yet met`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(scanCheck);
    ctx.registerCheck(zeroCheck);
  },
};

export default m;
