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

function codeFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) =>
      /\.(?:ts|js|mjs|cjs)$/.test(rel) && !rel.endsWith('.d.ts') && !rel.startsWith('dist/'));
  } catch {
    return [];
  }
}

/** Deprecated runtime APIs; regex literals are backslash-broken so this module never flags itself. */
const URL_PARSE = /\burl\s*\.\s*parse\s*\(/g;
const NEW_BUFFER = /\bnew\s+Buffer\s*\(/g;
const FS_EXISTS = /\bfs[A-Za-z0-9_$]*\.exists\s*\(/g;
const PROCESS_BINDING = /\bprocess\s*\.\s*binding\s*\(/g;

/** Legacy callback-style helpers and process internals (token built from parts). */
const WITH_CALLBACK_TOKEN = ['_', 'with', 'Call', 'back'].join('');
const LEGACY_HELPER = new RegExp(`\\b${WITH_CALLBACK_TOKEN}\\b`, 'g');
const PROCESS_INTERNAL = /\bprocess\s*\.\s*_[A-Za-z0-9_$]+/g;

const m: Module = {
  id: 'gate-node-deprecations',
  name: 'Node Deprecations Gate',
  category: 'gate',
  description: 'Static scan for deprecated Node APIs that will be removed in a future major: legacy url parsing, Buffer construction, fs.exists, and process internals.',
  keywords: ['deprecation', 'node', 'migration', 'legacy'],
  features: [
    { id: 'gate-node-deprecations:url-parse', name: 'url.parse scan', description: 'Legacy url.parse usage is flagged with the WHATWG URL replacement suggested.', kind: 'check' },
    { id: 'gate-node-deprecations:new-buffer', name: 'new Buffer scan', description: 'Buffer constructor calls are flagged in favor of Buffer.alloc and Buffer.from.', kind: 'check' },
    { id: 'gate-node-deprecations:fs-exists', name: 'fs.exists scan', description: 'The callback-style fs.exists API is flagged while existsSync passes untouched.', kind: 'check' },
    { id: 'gate-node-deprecations:process-binding', name: 'process.binding scan', description: 'Internal process bindings and legacy underscore-prefixed helpers are surfaced for review.', kind: 'check' },
  ],
  register(ctx) {
    const runtimeApiCheck: GateCheck = {
      id: 'gate-node-deprecations:runtime-apis',
      name: 'Deprecated runtime APIs',
      severity: 'warn',
      description: 'Detects url.parse, Buffer construction, fs.exists, and process.binding usage.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-node-deprecations:runtime-apis';
        try {
          const files = codeFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no JS/TS sources to scan', []);
          const findings: string[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind } of [
              { re: URL_PARSE, kind: 'url.parse — deprecated, use the WHATWG URL API' },
              { re: NEW_BUFFER, kind: 'Buffer constructor — use Buffer.alloc or Buffer.from' },
              { re: FS_EXISTS, kind: 'fs.exists — deprecated callback API, use existsSync or stat' },
              { re: PROCESS_BINDING, kind: 'process.binding — internal API, not covered by semver' },
            ] as const) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                findings.push(`${f}:${lineOf(text, m.index)} ${kind}`);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'warn', 'warn', `${findings.length} deprecated API usages — migrate before the next Node major`, findings.slice(0, 12));
          }
          return res(id, 'pass', 'warn', `no deprecated runtime APIs across ${files.length} files`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const legacyHelperCheck: GateCheck = {
      id: 'gate-node-deprecations:legacy-helpers',
      name: 'Legacy internal helpers',
      severity: 'warn',
      description: 'Detects the legacy with-callback helper pattern and underscore-prefixed process internals.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-node-deprecations:legacy-helpers';
        try {
          const files = codeFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no JS/TS sources to scan', []);
          const findings: string[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const { re, kind } of [
              { re: LEGACY_HELPER, kind: 'legacy with-callback helper — reimplement with promises or async' },
              { re: PROCESS_INTERNAL, kind: 'underscore-prefixed process internal — not a public API' },
            ] as const) {
              re.lastIndex = 0;
              let m: RegExpExecArray | null;
              while ((m = re.exec(text)) !== null) {
                findings.push(`${f}:${lineOf(text, m.index)} ${kind}`);
              }
            }
          }
          if (findings.length > 0) {
            return res(id, 'warn', 'warn', `${findings.length} legacy helper or internal API usages — review for removal`, findings.slice(0, 12));
          }
          return res(id, 'pass', 'warn', `no legacy helper patterns across ${files.length} files`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(runtimeApiCheck);
    ctx.registerCheck(legacyHelperCheck);
  },
};

export default m;
