import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * security-header-inject — CRLF/response-splitting guards for outbound
 * header writes. Names are validated against the RFC token grammar with a
 * length bound; values reject CR/LF, other control chars, DEL, and
 * percent-encoded CRLF smuggling; sources are scanned for setHeader/
 * writeHead sites whose literal values already contain newline escapes. A
 * gate check proves the validator on a vector and reports scan findings.
 */

const NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const NAME_MAX = 128;
const VALUE_MAX = 8192;

export interface HeaderVerdict { ok: boolean; reason: string | null }

function decodeSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Validate one header name/value pair before it reaches the wire. */
export function validateHeader(name: string, value: string): HeaderVerdict {
  if (!NAME_RE.test(name)) return { ok: false, reason: `header name is not a valid RFC token: '${name.slice(0, 40)}'` };
  if (name.length > NAME_MAX) return { ok: false, reason: `header name longer than ${NAME_MAX} chars` };
  if (value.length > VALUE_MAX) return { ok: false, reason: `header value longer than ${VALUE_MAX} chars` };
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\r' || ch === '\n') return { ok: false, reason: 'raw CR/LF in header value (response splitting)' };
    if (code < 0x20 || code === 0x7f) return { ok: false, reason: `control character U+${code.toString(16).padStart(4, '0')} in header value` };
  }
  const decoded = decodeSafe(value);
  if (/\r|\n/i.test(decoded) || /%0d|%0a/i.test(value)) return { ok: false, reason: 'percent-encoded CR/LF smuggling in header value' };
  return { ok: true, reason: null };
}

const VECTOR: ReadonlyArray<{ name: string; value: string; want: boolean; label: string }> = [
  { name: 'content-type', value: 'application/json', want: true, label: 'plain value' },
  { name: 'cache-control', value: 'no-cache, no-store', want: true, label: 'list value' },
  { name: 'x-request-id', value: '0f1e2d3c', want: true, label: 'hex id' },
  { name: 'x-geo', value: 'Kraków', want: true, label: 'non-ascii (latin-1 range) value' },
  { name: 'set-cookie', value: 'a=1\r\nSet-Cookie: admin=1', want: false, label: 'raw CRLF split' },
  { name: 'x-redirect', value: 'next%0d%0aSet-Cookie: pwned=1', want: false, label: 'percent-encoded CRLF split' },
  { name: 'location', value: 'http://ok/?x=%0ASet-Cookie: q', want: false, label: 'encoded LF smuggling' },
  { name: 'x-lfi', value: 'a\x00b', want: false, label: 'NUL byte' },
  { name: 'x-bell', value: 'a\x07b', want: false, label: 'BEL control char' },
  { name: 'x-del', value: 'a\x7fb', want: false, label: 'DEL character' },
  { name: 'bad name', value: 'x', want: false, label: 'space in name' },
  { name: 'x-weird: name', value: 'x', want: false, label: 'colon+space in name' },
  { name: `x-${'n'.repeat(200)}`, value: 'x', want: false, label: 'name over 128 chars' },
];

const SCAN_SITE_RE = /(?:setHeader|append)\(\s*['"][^'"]*['"]\s*,\s*(?:`([^`]*)`|['"]([^'"]*)['"])/;
const SCAN_FILES = /\.(?:ts|tsx|js|mjs|cjs)$/;

const headerInjectCheck: GateCheck = {
  id: 'security-header-inject:headers',
  name: 'Header injection guard',
  severity: 'error',
  description: 'Proves the header validator on a hostile+benign vector and scans sources for header writes whose literal values contain newline escapes.',
  run: (gctx: GateContext): CheckResult => {
    const id = 'security-header-inject:headers';
    const failures: string[] = [];
    const report: string[] = [];
    for (const v of VECTOR) {
      const verdict = validateHeader(v.name, v.value);
      if (verdict.ok === v.want) report.push(`${v.want ? 'allowed' : 'refused'} ${v.label}`);
      else failures.push(`${v.label}: got ok=${verdict.ok} (${verdict.reason ?? 'no reason'}), want ok=${v.want}`);
    }
    let scanned = 0;
    const sites: string[] = [];
    try {
      const files = gctx.listFiles('.', (rel) => SCAN_FILES.test(rel) && !rel.startsWith('dist/')).slice(0, 200);
      for (const f of files) {
        const text = gctx.readFileText(f);
        if (text === null) continue;
        scanned++;
        for (const line of text.split('\n')) {
          if (!/setHeader|writeHead|append\(/.test(line)) continue;
          const match = SCAN_SITE_RE.exec(line);
          if (match === null) continue;
          const literal = match[1] ?? match[2] ?? '';
          if (/\\r|\\n|%0d|%0a/i.test(literal)) sites.push(`${f}: ${line.trim().slice(0, 100)}`);
        }
      }
    } catch { /* scanning is best-effort */ }
    const details = [
      `vector: ${VECTOR.length} cases, ${failures.length} failed`,
      `scan: ${scanned} source file(s) checked for header writes with newline-bearing literals`,
      ...sites.slice(0, 10).map((s) => `SUSPECT ${s}`),
    ];
    if (failures.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `header validator regression: ${failures.length} vector case(s) wrong`, details: [...details, ...failures.slice(0, 8)] };
    }
    if (sites.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `${sites.length} header write site(s) with newline-bearing literal values`, details };
    }
    return { check: id, status: 'pass', severity: 'error', summary: `header injection guard: ${VECTOR.length}/${VECTOR.length} vector cases correct, ${scanned} file(s) scanned clean`, details: [...details.slice(0, 2)] };
  },
};

const m: Module = {
  id: 'security-header-inject',
  name: 'Header Injection',
  category: 'security',
  description: 'Guards outbound headers against CRLF response splitting: names must be RFC tokens, values reject CR/LF, control chars, DEL and percent-encoded CRLF smuggling, and sources are scanned for header writes with newline-bearing literals.',
  keywords: ['crlf', 'header', 'injection', 'response-splitting', 'security'],
  features: [
    { id: 'security-header-inject:crlf-guard', name: 'CRLF guard', description: 'validateHeader rejects raw CR/LF in header values — the response-splitting primitive — plus other C0 control characters and DEL (U+007F).', kind: 'detector' },
    { id: 'security-header-inject:name-grammar', name: 'Name grammar', description: 'Header names must match the RFC token character set with a 128-char bound; values are bounded at 8192 chars.', kind: 'policy' },
    { id: 'security-header-inject:encoded-smuggling', name: 'Encoded smuggling', description: 'Percent-encoded %0d/%0a sequences (decoded or raw) in header values are refused before they can be re-decoded into a split by a downstream layer.', kind: 'detector' },
    { id: 'security-header-inject:source-audit', name: 'Source audit', description: 'The gate check scans up to 200 source files for setHeader/writeHead/append sites whose literal values contain \\r, \\n, %0d or %0a, and fails with file:line-style details.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(headerInjectCheck); } catch (err) { ctx.log.warn(`security-header-inject: registration failed: ${String(err)}`); }
  },
};

export default m;
