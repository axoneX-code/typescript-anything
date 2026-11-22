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

/** Scannable files: source and JSON, with known noise (lockfiles, minified bundles) excluded. */
function scannableFiles(ctx: GateContext, codeOnly: boolean): string[] {
  try {
    return ctx.listFiles('.', (rel) => {
      if (rel.startsWith('dist/') || rel.endsWith('.d.ts') || rel.endsWith('.min.js')) return false;
      if (rel.endsWith('package-lock.json') || rel.endsWith('pnpm-lock.yaml') || rel.endsWith('yarn.lock')) return false;
      return codeOnly ? /\.(?:ts|js|mjs|cjs)$/.test(rel) : /\.(?:ts|js|mjs|cjs|json)$/.test(rel);
    });
  } catch {
    return [];
  }
}

/** Known secret shapes. Matched text is never printed — only file, line, kind, and length. */
const SECRET_PATTERNS: ReadonlyArray<{ re: RegExp; kind: string }> = [
  { re: /\bAKIA[0-9A-Z]{16}\b/g, kind: 'aws-access-key (key-patterns)' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, kind: 'github-token (github-tokens)' },
  { re: /-----BEGIN[^-\n]{0,32}PRIVATE KEY-----/g, kind: 'private-key-block (private-keys)' },
  { re: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}/g, kind: 'bearer-token (bearer-tokens)' },
];

/** Single/double-quoted string literal contents of at least 24 chars, one line. */
const STRING_LITERAL = /(['"])([^'"\\\n]{24,})\1/g;

function shannon(s: string): number {
  if (s.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let h = 0;
  for (const n of freq.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function charClasses(s: string): number {
  let c = 0;
  if (/[a-z]/.test(s)) c++;
  if (/[A-Z]/.test(s)) c++;
  if (/[0-9]/.test(s)) c++;
  if (/[^a-zA-Z0-9]/.test(s)) c++;
  return c;
}

/** Benign shapes that would otherwise trip the entropy detector (URLs, hashes). */
function benign(s: string): boolean {
  return s.includes('://') || /^(?:https?|wss?|data|file):/i.test(s) || /^sha\d+-/i.test(s);
}

const m: Module = {
  id: 'gate-secret-scan',
  name: 'Secret Scan Gate',
  category: 'gate',
  description: 'Pattern and entropy scan over sources and JSON for leaked credentials; findings are reported with location and kind only, never content.',
  keywords: ['secrets', 'entropy', 'security', 'leak'],
  features: [
    { id: 'gate-secret-scan:key-patterns', name: 'Key patterns', description: 'Matches well-known access-key shapes from cloud providers embedded in code.', kind: 'check' },
    { id: 'gate-secret-scan:private-keys', name: 'Private keys', description: 'Detects PEM private key blocks by their armored header line.', kind: 'check' },
    { id: 'gate-secret-scan:github-tokens', name: 'GitHub tokens', description: 'Detects classic and fine-grained GitHub token prefixes followed by random suffixes.', kind: 'check' },
    { id: 'gate-secret-scan:no-leak-printing', name: 'No-leak printing', description: 'Reports print file, line, kind, and length — the secret value itself is never reproduced in the gate report.', kind: 'check' },
  ],
  register(ctx) {
    const patternCheck: GateCheck = {
      id: 'gate-secret-scan:patterns',
      name: 'Known secret patterns',
      severity: 'error',
      description: 'Scans source and JSON files for known credential shapes.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-secret-scan:patterns';
        try {
          const files = scannableFiles(gctx, false);
          if (files.length === 0) return res(id, 'skip', 'error', 'no scannable files', []);
          const findings: string[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind } of SECRET_PATTERNS) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                findings.push(`${f}:${lineOf(text, m.index)} ${kind} — ${m[0].length} chars, content redacted (no-leak-printing)`);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'fail', 'error', `${findings.length} secret-shaped matches — rotate and remove them (content never printed)`, findings.slice(0, 12));
          }
          return res(id, 'pass', 'error', `no known secret patterns across ${files.length} files`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const entropyCheck: GateCheck = {
      id: 'gate-secret-scan:entropy',
      name: 'High-entropy literals',
      severity: 'error',
      description: 'Measures Shannon entropy of string literals in sources; random-looking literals above 5.2 bits/char are flagged for inspection.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-secret-scan:entropy';
        try {
          const files = scannableFiles(gctx, true);
          if (files.length === 0) return res(id, 'skip', 'error', 'no source files to scan', []);
          const findings: string[] = [];
          let literals = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            STRING_LITERAL.lastIndex = 0;
            let m: RegExpExecArray | null;
            while ((m = STRING_LITERAL.exec(text)) !== null) {
              const content = m[2] ?? '';
              literals++;
              if (benign(content)) continue;
              const h = shannon(content);
              if (h >= 5.2 && charClasses(content) >= 3) {
                findings.push(`${f}:${lineOf(text, m.index)} high-entropy literal (${h.toFixed(2)} bits/char, ${content.length} chars) — inspect for embedded key material (content never printed)`);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'fail', 'error', `${findings.length} suspicious high-entropy literals across ${literals} scanned literals`, findings.slice(0, 10));
          }
          return res(id, 'pass', 'error', `${literals} string literals scanned — none above the 5.2 bits/char threshold`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(patternCheck);
    ctx.registerCheck(entropyCheck);
  },
};

export default m;
