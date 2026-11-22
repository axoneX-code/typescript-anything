import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * security-secret-redact — pattern + entropy scan over .ts/.js/.json for
 * leaked credentials. Findings are reported as file:line + kind + length
 * only; matched content is never echoed into the gate report (safe-printing).
 * A remediation kind-map tells the operator what to rotate per finding kind.
 * Regexes are written so this module never flags itself.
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

/** Scannable text files: sources and JSON, with lockfiles and minified blobs excluded (hash noise). */
function scannableFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) => {
      if (rel.startsWith('dist/') || rel.endsWith('.d.ts') || rel.endsWith('.min.js')) return false;
      if (rel.endsWith('package-lock.json') || rel.endsWith('pnpm-lock.yaml') || rel.endsWith('yarn.lock') || rel.endsWith('bun.lockb')) return false;
      return /\.(?:ts|js|mjs|cjs|json)$/.test(rel);
    });
  } catch {
    return [];
  }
}

/** Known credential shapes (token-patterns). Matched text is never printed. */
const TOKEN_PATTERNS: ReadonlyArray<{ re: RegExp; kind: string }> = [
  { re: /\bAKIA[0-9A-Z]{16}\b/g, kind: 'aws-access-key' },
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, kind: 'github-token' },
  { re: /-----BEGIN[^-\n]{0,32}PRIVATE KEY-----/g, kind: 'private-key-block' },
  { re: /\bBearer\s+[A-Za-z0-9._~+/-]{24,}/g, kind: 'bearer-token' },
];

/** Remediation text per finding kind — the kind-map backs reporting without echoing content. */
const KIND_MAP: Readonly<Record<string, string>> = {
  'aws-access-key': 'rotate at the provider and purge history',
  'github-token': 'revoke immediately in the provider UI',
  'private-key-block': 'move to a secret manager and reissue the key',
  'bearer-token': 'rotate the session that issued it',
  'high-entropy-literal': 'inspect by hand — random-looking literal',
};

const STRING_LITERAL = /(['"])([^'"\\\n]{24,})\1/g;

function shannon(s: string): number {
  if (s.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1);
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

/** Benign shapes that would otherwise trip the entropy guard: URLs and digest-prefixed hashes. */
function benign(s: string): boolean {
  return s.includes('://') || /^(?:https?|wss?|data|file):/i.test(s) || /^sha\d+-/i.test(s) || /^-----/.test(s);
}

interface Finding {
  file: string;
  line: number;
  kind: string;
  len: number;
  entropy?: number;
}

const m: Module = {
  id: 'security-secret-redact',
  name: 'Secret Redaction Gate',
  category: 'security',
  description: 'Pattern and entropy scan over sources and JSON for leaked credentials; findings report file, line, kind, and length only — matched content is never printed.',
  keywords: ['secrets', 'entropy', 'redaction', 'security', 'leak'],
  features: [
    { id: 'security-secret-redact:token-patterns', name: 'Token patterns', description: 'Matches well-known provider key shapes (AWS access keys, GitHub tokens, armored private-key headers, bearer tokens).', kind: 'detector' },
    { id: 'security-secret-redact:entropy-guard', name: 'Entropy guard', description: 'Flags high-entropy string literals at or above 5.2 bits/char with at least three character classes, excluding URLs and digest strings.', kind: 'detector' },
    { id: 'security-secret-redact:safe-printing', name: 'Safe printing', description: 'Report lines carry file, line, kind, and length only — the secret value itself is never reproduced in the gate report.', kind: 'policy' },
    { id: 'security-secret-redact:kind-map', name: 'Kind map', description: 'Maps every finding kind to a concrete remediation action so reports end in next steps, not raw matches.', kind: 'policy' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'security-secret-redact:scan',
      name: 'Secret patterns and entropy',
      severity: 'error',
      description: 'Scans .ts/.js/.json for known credential shapes and high-entropy literals; redacts all content.',
      run(gctx: GateContext): CheckResult {
        const id = 'security-secret-redact:scan';
        try {
          const files = scannableFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'error', 'no scannable files', []);
          const findings: Finding[] = [];
          let literals = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind } of TOKEN_PATTERNS) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                findings.push({ file: f, line: lineOf(text, m.index), kind, len: m[0].length });
              }
            }
            STRING_LITERAL.lastIndex = 0;
            let lm: RegExpExecArray | null;
            while ((lm = STRING_LITERAL.exec(text)) !== null) {
              const content = lm[2] ?? '';
              literals++;
              if (benign(content)) continue;
              const h = shannon(content);
              if (h >= 5.2 && charClasses(content) >= 3) {
                findings.push({ file: f, line: lineOf(text, lm.index), kind: 'high-entropy-literal', len: content.length, entropy: h });
              }
            }
          }
          if (findings.length > 0) {
            const details = findings.slice(0, 12).map((fd) => {
              const entropyNote = fd.entropy !== undefined ? `, ${fd.entropy.toFixed(2)} bits/char` : '';
              const action = KIND_MAP[fd.kind] ?? 'review by hand';
              return `${fd.file}:${fd.line} ${fd.kind} — ${fd.len} chars${entropyNote}; content redacted (safe-printing); action: ${action}`;
            });
            return res(id, 'fail', 'error', `${findings.length} secret-shaped findings across ${files.length} files — rotate and remove (content never printed)`, details);
          }
          return res(id, 'pass', 'error', `no secret-shaped content across ${files.length} files (${literals} literals measured by the entropy guard)`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
