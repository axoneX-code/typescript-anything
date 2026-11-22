import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * unicode-trojan-source — CVE-2021-42574 defense. Bidi override and isolate
 * controls (RLO U+202E, RLE U+202B, LRI/RLI/FSI/PDI U+2066–U+2069) reorder
 * what a human sees versus what the compiler reads. This check is
 * deliberately conservative: ANY occurrence in any scanned source line is
 * an error with file:line — no attempt is made to decide whether the
 * control sits in a "safe" string position, because that decision is the
 * vulnerability. Patterns are written with escapes so this module never
 * flags itself.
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

/**
 * Scanned surface: every .ts/.js source in the repo (dist and declarations
 * excluded). Unlike the pollution/confusable checks this scan does not
 * carve out fixture trees — a bidi control is never legitimate in source
 * text, even inside a corpus module, which uses escape sequences when it
 * needs to describe one.
 */
function sourceFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) =>
      /\.(?:ts|js|mjs|cjs)$/.test(rel) && !rel.endsWith('.d.ts') && !rel.startsWith('dist/'));
  } catch {
    return [];
  }
}

/** bidi-controls: the six characters that flip or isolate display order. */
const BIDI_CONTROLS = /[\u202e\u202b\u2066-\u2069]/g;

function cpAt(text: string, idx: number): string {
  const cp = text.codePointAt(idx);
  return cp === undefined ? '?' : `U+${cp.toString(16).toUpperCase()}`;
}

const m: Module = {
  id: 'unicode-trojan-source',
  name: 'Trojan Source Guard',
  category: 'security',
  description: 'Errors on any bidirectional control character (RLO/RLE, LRI/RLI/FSI/PDI) in source text — the trojan-source attack where rendering and logic disagree.',
  keywords: ['trojan-source', 'bidi', 'unicode', 'security', 'cve-2021-42574'],
  features: [
    { id: 'unicode-trojan-source:bidi-controls', name: 'Bidi controls', description: 'Detects RLO U+202E, RLE U+202B, and the U+2066–U+2069 isolate controls that reorder rendered text.', kind: 'detector' },
    { id: 'unicode-trojan-source:any-occurrence-flag', name: 'Any occurrence flag', description: 'Every single occurrence is flagged — including ones inside string literals, comments, and identifiers.', kind: 'policy' },
    { id: 'unicode-trojan-source:conservative-scan', name: 'Conservative scan', description: 'No attempt to classify "safe" positions: deciding a bidi control is safely placed is itself the vulnerability.', kind: 'policy' },
    { id: 'unicode-trojan-source:fileline-details', name: 'File:line details', description: 'Each finding reports file:line plus the exact control code point for byte-level cleanup.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'unicode-trojan-source:bidi',
      name: 'Trojan-source bidi controls',
      severity: 'error',
      description: 'Flags every bidi control character occurrence in project sources.',
      run(gctx: GateContext): CheckResult {
        const id = 'unicode-trojan-source:bidi';
        try {
          const files = sourceFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no sources to scan', []);
          const findings: string[] = [];
          let occurrences = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            BIDI_CONTROLS.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = BIDI_CONTROLS.exec(text)) !== null) {
              occurrences++;
              findings.push(`${f}:${lineOf(text, m.index)} ${cpAt(text, m.index)} bidi control — any-occurrence-flag (conservative-scan); replace the raw control with an escape sequence or delete it`);
            }
          }
          if (findings.length > 0) {
            return res(id, 'fail', 'error', `${occurrences} bidi control character(s) across ${files.length} files — trojan-source risk (fileline-details)`, findings.slice(0, 12));
          }
          return res(id, 'pass', 'error', `no bidi control characters across ${files.length} sources — trojan-source guard clean`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
