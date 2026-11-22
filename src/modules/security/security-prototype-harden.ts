import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * security-prototype-harden — static scan for prototype-pollution shapes:
 * bracket/dot proto-key assignment, empty-literal Object-dot-assign merge
 * targets, and lodash-style deep-merge call sites escalated when an untrusted
 * JSON.parse sits within a few lines of them. Severity error, findings are
 * file:line precise. Regexes are written so this module never flags itself.
 */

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

/** First-party sources only: dist, declarations, and known-bad torture fixtures (fuzz corpora, tests, examples) are out of scope. */
function prodSources(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) => {
      if (!/\.(?:ts|js|mjs|cjs)$/.test(rel)) return false;
      if (rel.endsWith('.d.ts') || rel.startsWith('dist/')) return false;
      if (rel.startsWith('src/modules/fuzz/')) return false;
      if (rel.startsWith('test/') || rel.startsWith('tests/')) return false;
      if (rel.startsWith('examples/') || rel.includes('/fixtures/')) return false;
      return true;
    });
  } catch {
    return [];
  }
}

const PROTO_BRACKET = /\[\s*['"]__proto__['"]\s*\]\s*=[^=]/g;      // bracket-assign of the proto key
const PROTO_DOT = /\.\s*__proto__\s*=[^=]/g;                       // dot-assign of the proto key
const ASSIGN_EMPTY_TARGET = /\bObject\.assign\s*\(\s*\{\s*\}\s*,/g; // Object-dot-assign onto a fresh literal
const MERGE_FAMILY = /(?<![\w.$])(?:merge|mergeWith|defaultsDeep)\s*\(/g; // lodash-style deep-merge call
const JSON_PARSE_TEST = /\bJSON\.parse\s*\(/; // non-global: stateless line test

interface Site {
  file: string;
  line: number;
  kind: string;
  note: string;
}

function scanFile(file: string, text: string): Site[] {
  const sites: Site[] = [];
  const push = (re: RegExp, kind: string, note: string): void => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      sites.push({ file, line: lineOf(text, m.index), kind, note });
    }
  };
  push(PROTO_BRACKET, 'proto-assign (proto-assign-scan)', 'bracket __proto__ assignment writes the prototype chain');
  push(PROTO_DOT, 'proto-assign (proto-assign-scan)', 'dot __proto__ assignment writes the prototype chain');
  push(ASSIGN_EMPTY_TARGET, 'unsafe-assign-target (merge-scan)', 'Object.assign onto a fresh literal copies __proto__/constructor keys from later arguments');
  push(MERGE_FAMILY, 'merge-family (merge-scan)', 'deep-merge call site — verify every source object is trusted');
  // jsonparse-sink: escalate merge-shaped sites that sit near a JSON.parse of potentially untrusted text.
  const lines = text.split('\n');
  for (const s of sites) {
    if (!s.kind.startsWith('merge-family') && !s.kind.startsWith('unsafe-assign-target')) continue;
    const zero = s.line - 1;
    for (let j = Math.max(0, zero - 4); j <= Math.min(lines.length - 1, zero + 4); j++) {
      if (JSON_PARSE_TEST.test(lines[j] ?? '')) {
        s.kind += ' +jsonparse-sink';
        s.note += ` — untrusted JSON.parse within 4 lines (see line ${j + 1})`;
        break;
      }
    }
  }
  return sites;
}

const m: Module = {
  id: 'security-prototype-harden',
  name: 'Prototype Pollution Hardening',
  category: 'security',
  description: 'Gate check that errors on prototype-pollution shapes in first-party sources: __proto__ assignments, empty-target Object.assign merges, and deep-merge sites fed by JSON.parse of untrusted text.',
  keywords: ['prototype-pollution', 'security', 'merge', 'proto', 'static-scan'],
  features: [
    { id: 'security-prototype-harden:proto-assign-scan', name: 'Proto assign scan', description: 'Detects bracket and dot __proto__ assignment sites that walk the prototype chain.', kind: 'detector' },
    { id: 'security-prototype-harden:merge-scan', name: 'Merge scan', description: 'Detects Object.assign onto a fresh literal and lodash-style deep-merge call sites in production sources.', kind: 'detector' },
    { id: 'security-prototype-harden:jsonparse-sink', name: 'JSON.parse sink', description: 'Escalates merge-shaped sites when an untrusted JSON.parse sits within four lines — the classic pollution recipe.', kind: 'detector' },
    { id: 'security-prototype-harden:fileline-details', name: 'File:line details', description: 'Every finding carries an exact file:line location plus a remediation note in the gate report.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'security-prototype-harden:scan',
      name: 'Prototype pollution patterns',
      severity: 'error',
      description: 'Scans first-party .ts/.js sources for proto-assign, unsafe assign targets, merge-family calls, and nearby JSON.parse sinks.',
      run(gctx: GateContext): CheckResult {
        const id = 'security-prototype-harden:scan';
        try {
          const files = prodSources(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no first-party sources to scan', []);
          const sites: Site[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            sites.push(...scanFile(f, text));
          }
          if (sites.length > 0) {
            const details = sites.slice(0, 12).map((s) => `${s.file}:${s.line} ${s.kind} — ${s.note} (fileline-details)`);
            return res(id, 'fail', 'error', `${sites.length} prototype-pollution-shaped sites across ${files.length} first-party files`, details);
          }
          return res(id, 'pass', 'error', `no proto-assign, unsafe assign-target, or merge-family sites across ${files.length} first-party files`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
