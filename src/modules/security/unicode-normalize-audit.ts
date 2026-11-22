import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * unicode-normalize-audit — mixed NFC/NFD detection. Identifier-like tokens
 * and string literals are flagged when they contain combining marks
 * (U+0300–U+036F) and their raw bytes differ from their NFC form — i.e. the
 * same base letter is spelled in decomposed form while the file elsewhere
 * uses precomposed text. Warn severity, file:line report. All mark patterns
 * are written with escape sequences so this module never flags itself.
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

/** First-party sources; fixture trees with intentionally weird text are out of scope. */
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

/** Combining diacriticals (combining-marks), escaped so this file itself stays clean. */
const HAS_MARK = /[\u0300-\u036f]/;
/** Identifier-like token that carries at least one combining mark. */
const IDENT_WITH_MARKS = /[A-Za-z_$][A-Za-z0-9_$]*[\u0300-\u036f][A-Za-z0-9_$\u0300-\u036f]*/g;
/** Single-line string literal contents (no escapes — escaped content cannot hold raw marks anyway). */
const STR_LITERAL = /(['"])([^'"\\\n]+)\1/g;

/** normalize-compare: raw differs from NFC while combining marks are present — the mixed-form signature. */
function mixedForm(token: string): boolean {
  return HAS_MARK.test(token) && token.normalize('NFC') !== token;
}

function firstMarkCp(token: string): string {
  for (const ch of token) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp >= 0x0300 && cp <= 0x036f) return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return 'U+0300..U+036F';
}

interface Finding {
  file: string;
  line: number;
  kind: string;
  mark: string;
  length: number;
}

function scanText(file: string, text: string): Finding[] {
  const findings: Finding[] = [];
  IDENT_WITH_MARKS.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = IDENT_WITH_MARKS.exec(text)) !== null) {
    const token = m[0];
    if (mixedForm(token)) {
      findings.push({ file, line: lineOf(text, m.index), kind: 'identifier', mark: firstMarkCp(token), length: token.length });
    }
  }
  STR_LITERAL.lastIndex = 0;
  while ((m = STR_LITERAL.exec(text)) !== null) {
    const content = m[2] ?? '';
    if (mixedForm(content)) {
      findings.push({ file, line: lineOf(text, m.index), kind: 'string-literal', mark: firstMarkCp(content), length: content.length });
    }
  }
  return findings;
}

const m: Module = {
  id: 'unicode-normalize-audit',
  name: 'Unicode Normalization Audit',
  category: 'security',
  description: 'Warns on identifier and string-literal tokens that mix NFC and NFD spellings of the same base letter — decomposed forms that survive a raw-vs-NFC comparison and contain combining marks.',
  keywords: ['unicode', 'nfc', 'nfd', 'normalization', 'i18n', 'audit'],
  features: [
    { id: 'unicode-normalize-audit:mixed-forms-detect', name: 'Mixed forms detect', description: 'Flags tokens whose raw bytes differ from their NFC normal form while combining marks are present.', kind: 'detector' },
    { id: 'unicode-normalize-audit:combining-marks', name: 'Combining marks', description: 'Detection is scoped to combining diacriticals U+0300–U+036F and reports the first mark code point per finding.', kind: 'detector' },
    { id: 'unicode-normalize-audit:normalize-compare', name: 'Normalize compare', description: 'The comparison is normalize("NFC") versus raw bytes — the canonical equivalence oracle.', kind: 'utility' },
    { id: 'unicode-normalize-audit:fileline-report', name: 'File:line report', description: 'Every warning carries an exact file:line location, token kind, mark code point, and token length.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'unicode-normalize-audit:mixed-forms',
      name: 'Mixed NFC/NFD forms',
      severity: 'warn',
      description: 'Scans sources for identifiers and literals spelled in decomposed (NFD) form.',
      run(gctx: GateContext): CheckResult {
        const id = 'unicode-normalize-audit:mixed-forms';
        try {
          const files = prodSources(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no first-party sources to scan', []);
          const findings: Finding[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            findings.push(...scanText(f, text));
          }
          if (findings.length > 0) {
            const details = findings.slice(0, 10).map((fd) => `${fd.file}:${fd.line} mixed NFC/NFD form in ${fd.kind} (${fd.mark}, ${fd.length} chars) — normalize the source to NFC`);
            return res(id, 'warn', 'warn', `${findings.length} decomposed-form tokens across ${files.length} files — mixed NFC/NFD spellings of the same base letter`, details);
          }
          return res(id, 'pass', 'warn', `no mixed NFC/NFD tokens across ${files.length} files`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
