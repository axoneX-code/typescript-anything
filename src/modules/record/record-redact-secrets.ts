import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

interface Scrubber {
  id: string;
  re: RegExp;
  replacement: string;
}

/** Ordered secret patterns: first match wins per overlapping region. */
const SCRUBBERS: ReadonlyArray<Scrubber> = [
  {
    id: 'pem-private-key',
    re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED-PRIVATE-KEY]',
  },
  { id: 'bearer-token', re: /\b[Bb]earer\s+[A-Za-z0-9\-._~+/]+=*/g, replacement: '[REDACTED-BEARER]' },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g, replacement: '[REDACTED-JWT]' },
  { id: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: '[REDACTED-AWS-KEY]' },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED-GITHUB-TOKEN]' },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, replacement: '[REDACTED-SLACK-TOKEN]' },
  {
    id: 'secret-assignment',
    re: /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|pwd)\b\s*[:=]\s*["'`][^"'`\n]{6,}["'`]/gi,
    replacement: '[REDACTED-SECRET]',
  },
];

interface PatternHit {
  pattern: string;
  count: number;
}

function scrubString(s: string): { value: string; hits: PatternHit[] } {
  const hits: PatternHit[] = [];
  let value = s;
  for (const sc of SCRUBBERS) {
    const matches = value.match(sc.re);
    if (matches && matches.length) {
      hits.push({ pattern: sc.id, count: matches.length });
      value = value.replace(sc.re, sc.replacement);
    }
  }
  return { value, hits };
}

interface PathHit {
  path: string;
  pattern: string;
}

/** Walk a case payload and REPLACE matching string values in place. */
function scrubInPlace(node: unknown, hits: PathHit[], depth = 0, prefix = ''): void {
  if (depth > 8) return;
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      const el = node[i];
      if (typeof el === 'string') {
        const { value, hits: found } = scrubString(el);
        if (value !== el) {
          node[i] = value;
          for (const h of found) hits.push({ path: `${prefix}[${i}]`, pattern: h.pattern });
        }
      } else if (el && typeof el === 'object') {
        scrubInPlace(el, hits, depth + 1, `${prefix}[${i}]`);
      }
    }
    return;
  }
  if (node && typeof node === 'object') {
    const obj = node as Record<string, unknown>;
    for (const key of Object.keys(obj)) {
      const v = obj[key];
      if (typeof v === 'string') {
        const { value, hits: found } = scrubString(v);
        if (value !== v) {
          obj[key] = value;
          for (const h of found) hits.push({ path: `${prefix}${key}`, pattern: h.pattern });
        }
      } else if (v && typeof v === 'object') {
        scrubInPlace(v, hits, depth + 1, `${prefix}${key}.`);
      }
    }
  }
}

/** Accepts the current bus payload ({ id, unit }) or a richer row payload. */
function caseLike(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['case', 'row']) {
    const inner = p[key];
    if (inner && typeof inner === 'object') return inner as Record<string, unknown>;
  }
  return p;
}

const m: Module = {
  id: 'record-redact-secrets',
  name: 'Redact Secrets',
  category: 'record',
  description: 'Regex-scrubs private keys, bearer tokens, JWTs, AWS-style AKIA keys and secret assignments out of encoded cases before they settle on disk, leaving an audit trail in .ta/redaction.json.',
  keywords: ['redact', 'secrets', 'bearer', 'private-key', 'scrub'],
  features: [
    { id: 'record-redact-secrets:secret-patterns', name: 'Secret patterns', description: 'Ordered pattern set covering secret-bearing assignments (api_key=…, password: …) that scrubs matching substrings inside any recorded string value.', kind: 'policy' },
    { id: 'record-redact-secrets:bearer-scrub', name: 'Bearer scrub', description: 'Authorization-style Bearer tokens and JWT-looking three-part strings are replaced with [REDACTED-BEARER]/[REDACTED-JWT] tokens.', kind: 'policy' },
    { id: 'record-redact-secrets:key-scrub', name: 'Key scrub', description: 'PEM/RSA private key blocks and AWS-style AKIA/ASIA access key ids are replaced before evidence is archived, including nested copies.', kind: 'policy' },
    { id: 'record-redact-secrets:audit-trail', name: 'Audit trail', description: 'Writes .ta/redaction.json listing every scrubbed case id, the JSON path and pattern of each hit plus per-pattern totals; case ids stay stable on purpose (pre-scrub derivation is documented).', kind: 'hook' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    let liveHits = 0;

    // in-flight scrub: mutates row payloads carried on the bus (richer payloads) in place
    ctx.on('record:case', (payload: unknown) => {
      const row = caseLike(payload);
      if (!row) return;
      const hits: PathHit[] = [];
      scrubInPlace(row, hits);
      liveHits += hits.length;
    });

    // authoritative scrub: rewrite the persisted JSONL whenever any case carried a secret
    ctx.on('record:after', async () => {
      try {
        const casesFile = path.join(config.artifactsDir, 'cases.jsonl');
        let text = '';
        try {
          text = await fsp.readFile(casesFile, 'utf8');
        } catch {
          return; // nothing recorded — nothing to scrub
        }
        const scrubbed: Array<{ id: string; unit: string; hits: PathHit[] }> = [];
        const patternTotals: Record<string, number> = {};
        const rewritten: string[] = [];
        let casesScanned = 0;
        for (const line of text.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          casesScanned++;
          let row: Record<string, unknown>;
          try {
            row = JSON.parse(t) as Record<string, unknown>;
          } catch {
            rewritten.push(t); // keep malformed lines byte-identical
            continue;
          }
          const hits: PathHit[] = [];
          scrubInPlace(row, hits);
          if (hits.length) {
            scrubbed.push({ id: String(row['id'] ?? ''), unit: String(row['unit'] ?? ''), hits: hits.slice(0, 32) });
            for (const h of hits) patternTotals[h.pattern] = (patternTotals[h.pattern] ?? 0) + 1;
          }
          rewritten.push(JSON.stringify(row));
        }
        if (scrubbed.length) {
          const tmp = `${casesFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.mkdir(path.dirname(casesFile), { recursive: true });
          await fsp.writeFile(tmp, rewritten.join('\n') + '\n', 'utf8');
          await fsp.rename(tmp, casesFile);
        }
        const report = {
          generatedAt: new Date().toISOString(),
          casesScanned,
          casesRewritten: scrubbed.length,
          totalHits: Object.values(patternTotals).reduce((a, b) => a + b, 0),
          liveBusHits: liveHits,
          patternTotals,
          scrubbed: scrubbed.slice(0, 100),
          note: 'Case ids were derived from pre-scrub inputs and are kept stable intentionally; scrubbing changes content, not identity.',
        };
        const file = path.join(config.artifactsDir, 'redaction.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        if (scrubbed.length) {
          ctx.log.warn(`record-redact-secrets: scrubbed ${scrubbed.length} cases carrying secrets (see redaction.json)`);
        }
      } catch (err) {
        ctx.log.warn(`record-redact-secrets failed: ${String(err)}`);
      }
    });
  },
};

export default m;
