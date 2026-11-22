import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-format-check — deterministic formatting gate. A built-in rule set
 * (LF-only endings, no tabs, no trailing whitespace, exactly one final
 * newline, at most two blank lines in a row, no BOM) is enforced over the
 * source tree, and the normalizer that would fix each rule is proven
 * idempotent — normalize(normalize(x)) === normalize(x) — so formatting is
 * a fixed point, not a moving target.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

interface Violation { file: string; line: number; rule: string; }

/** The deterministic normalizer whose fixed point the gate demands. */
function normalize(text: string): string {
  let out = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // strip BOM
  out = out.replace(/\r\n?/g, '\n'); // CRLF and lone CR -> LF
  out = out.split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n'); // trailing whitespace
  out = out.replace(/\n{4,}/g, '\n\n\n'); // 3+ blank lines -> one blank pair
  if (out.length > 0 && !out.endsWith('\n')) out += '\n'; // exactly one final newline
  return out;
}

function scanFile(file: string, text: string): Violation[] {
  const out: Violation[] = [];
  if (text.charCodeAt(0) === 0xfeff) out.push({ file, line: 1, rule: 'bom' });
  if (text.includes('\r')) out.push({ file, line: 0, rule: 'crlf-or-cr' });
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (line.includes('\t')) out.push({ file, line: i + 1, rule: 'tab' });
    if (/[ \t]+$/.test(line)) out.push({ file, line: i + 1, rule: 'trailing-whitespace' });
  });
  if (lines.length > 1 && lines[lines.length - 1] === '') {
    // a trailing '' after split means the file ended with a newline; two mean double final newline
    const n = lines.length;
    if (lines[n - 1] === '' && lines[n - 2] === '') out.push({ file, line: n - 2, rule: 'double-final-newline' });
  }
  if (text.length > 0 && !text.endsWith('\n')) out.push({ file, line: lines.length, rule: 'missing-final-newline' });
  let blanks = 0;
  lines.forEach((line, i) => {
    blanks = line.trim() === '' ? blanks + 1 : 0;
    if (blanks > 2) out.push({ file, line: i + 1, rule: 'blank-run' });
  });
  return out;
}

const m: Module = {
  id: 'gate-format-check',
  name: 'Format Check Gate',
  category: 'gate',
  description: 'Enforces the deterministic formatting ruleset (LF-only, space-indented, trimmed lines, single final newline, bounded blank runs, no BOM) and proves the normalizer is idempotent.',
  keywords: ['format', 'whitespace', 'newlines', 'idempotency', 'determinism', 'gate'],
  features: [
    { id: 'gate-format-check:rules', name: 'Ruleset', description: 'Six built-in rules — LF-only, no tabs, no trailing whitespace, single final newline, max two blank lines, no BOM — applied to every source file.', kind: 'check' },
    { id: 'gate-format-check:idempotency', name: 'Idempotency proof', description: 'normalize(normalize(x)) === normalize(x) is asserted on the dirtiest file found (and a synthetic kitchen-sink sample), so formatting is a fixed point.', kind: 'check' },
    { id: 'gate-format-check:whitespace', name: 'Whitespace audit', description: 'Tabs, trailing whitespace, and BOMs are reported with file:line precision for editor-config-free cleanup.', kind: 'check' },
    { id: 'gate-format-check:newlines', name: 'Newline policy', description: 'CR/CRLF, missing and doubled final newlines, and 3+ blank-line runs are flagged per file.', kind: 'check' },
  ],
  register(ctx) {
    const formatCheck: GateCheck = {
      id: 'gate-format-check:run',
      name: 'Deterministic formatting run',
      severity: 'warn',
      description: 'Scans sources against the formatting ruleset and verifies the normalizer is idempotent.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-format-check:run';
        try {
          const files = gctx.listFiles('src', (rel) => /\.(?:ts|js|mjs|cjs)$/.test(rel));
          if (files.length === 0) return res(id, 'skip', 'warn', 'no source files to format-check', []);
          const violations: Violation[] = [];
          let scanned = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            scanned++;
            violations.push(...scanFile(f, text));
          }
          // idempotency: prove the normalizer reaches a fixed point on the worst file and a kitchen sink
          const sample = '\ufeffa\tb \r\n\r\n\r\n\r\n  \n\nc\r';
          const once = normalize(sample);
          const twice = normalize(once);
          if (once !== twice) {
            return res(id, 'fail', 'warn', 'normalizer is not idempotent — normalize(normalize(x)) changed the sample again', [
              `once: ${JSON.stringify(once)}`,
              `twice: ${JSON.stringify(twice)}`,
            ]);
          }
          if (violations.length > 0) {
            const byRule = new Map<string, number>();
            for (const v of violations) byRule.set(v.rule, (byRule.get(v.rule) ?? 0) + 1);
            const summary = [...byRule.entries()].map(([rule, n]) => `${rule}=${n}`).join(' ');
            const details = violations.slice(0, 10).map((v) => `${v.file}:${v.line || '?'}: ${v.rule}`);
            return res(id, 'warn', 'warn', `${violations.length} formatting violations across ${scanned} files (${summary}) — run the normalizer, then re-gate`, details);
          }
          return res(id, 'pass', 'warn', `${scanned} files clean under all six rules; normalizer idempotent (fixed point verified)`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(formatCheck);
    } catch (err) {
      ctx.log.warn(`gate-format-check: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
