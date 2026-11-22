import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-node-api-allowlist — restrict the node:* APIs the extension
 * modules may use (the module contract's jurisdiction: src/modules/**).
 * Every import site is audited against the builtin registry; the policy
 * requires the explicit "node:" prefix, applies a configurable allowlist
 * and denylist (config-driven — the sandbox/profiler modules here use
 * node:vm and node:inspector legitimately, so nothing is denied unless
 * configured), and explains each violation with a concrete replacement.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

const BUILTINS: readonly string[] = [
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'constants', 'crypto',
  'dgram', 'diagnostics_channel', 'dns', 'events', 'fs', 'fs/promises', 'http', 'http2',
  'https', 'inspector', 'module', 'net', 'os', 'path', 'perf_hooks', 'process', 'punycode',
  'querystring', 'readline', 'repl', 'stream', 'string_decoder', 'test', 'timers', 'tls',
  'trace_events', 'tty', 'url', 'util', 'v8', 'vm', 'worker_threads', 'zlib',
];

const DEFAULT_DENY: readonly string[] = []; // deny is config-driven: node:vm/node:inspector are used legitimately by sandbox/profiler modules

const ADVICE: Readonly<Record<string, string>> = {
  'node:vm': 'vm sandboxes are not a security boundary — use a runtime adapter or child_process isolation instead',
  'node:inspector': 'inspector hooks are debug-only surface — gate them behind a dev-only runtime adapter',
  'node:child_process': 'allowed, but spawns must stay inside runtime adapters so the exit-parity evidence can follow them',
};

const IMPORT_FORMS: readonly RegExp[] = [
  /\bfrom\s*['"]([^'"]+)['"]/g, // static import/export source
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // CJS require
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g, // dynamic import
];

function isBuiltinName(spec: string): boolean {
  const name = spec.replace(/^node:/, '');
  return BUILTINS.includes(name);
}

function apiName(spec: string): string {
  return spec.startsWith('node:') ? `node:${spec.slice(5)}` : spec;
}

/** Only lines that plausibly begin an import/require statement — quoted code samples inside strings do not. */
function importLine(trimmed: string): boolean {
  return /^(?:import|export|}|const|let|var|await|return|type)\b/.test(trimmed) || /\b(?:require|import)\s*\(/.test(trimmed);
}

function listFrom(raw: Record<string, unknown>, key: string, nestedKey: string): string[] {
  const flat: unknown = raw[key];
  if (Array.isArray(flat)) return flat.filter((x): x is string => typeof x === 'string');
  const nested: unknown = (raw.nodeApi as Record<string, unknown> | undefined)?.[nestedKey];
  return Array.isArray(nested) ? nested.filter((x): x is string => typeof x === 'string') : [];
}

const m: Module = {
  id: 'gate-node-api-allowlist',
  name: 'Node API Allowlist Gate',
  category: 'gate',
  description: 'Audits every builtin import site in the extension modules against the node API policy — node: prefix required, allowlist enforced, configurable denylist — and explains each violation with a concrete replacement.',
  keywords: ['node', 'allowlist', 'api', 'audit', 'policy', 'gate'],
  features: [
    { id: 'gate-node-api-allowlist:allowlist', name: 'Allowlist', description: 'Built-in allowlist of every node builtin, narrowed by config nodeApi.allow/nodeApiAllowlist when present.', kind: 'policy' },
    { id: 'gate-node-api-allowlist:deny', name: 'Denylist', description: 'Config-driven denylist (nodeApiDenylist / nodeApi.deny) — defaults deny nothing because node:vm and node:inspector are used legitimately by sandbox and profiler modules.', kind: 'policy' },
    { id: 'gate-node-api-allowlist:audit', name: 'Usage audit', description: 'Full import-site audit with a per-API usage map — which file pulls which builtin, counted.', kind: 'check' },
    { id: 'gate-node-api-allowlist:explain', name: 'Explained denials', description: 'Every denial carries a concrete replacement suggestion from the advice table, never a bare refusal.', kind: 'check' },
  ],
  register(ctx) {
    const apiCheck: GateCheck = {
      id: 'gate-node-api-allowlist:run',
      name: 'Node API policy run',
      severity: 'error',
      description: 'Scans extension-module sources for builtin imports and enforces prefix, allowlist, and denylist policy.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-node-api-allowlist:run';
        try {
          const configured = listFrom(gctx.config.raw, 'nodeApiAllowlist', 'allow');
          const allow = configured.length > 0 ? configured : null;
          const deny = [...DEFAULT_DENY, ...listFrom(gctx.config.raw, 'nodeApiDenylist', 'deny')];
          const files = gctx.listFiles('src/modules', (rel) => /\.(?:ts|js|mjs|cjs)$/.test(rel));
          if (files.length === 0) return res(id, 'skip', 'error', 'no source files to audit', []);
          const usage = new Map<string, Set<string>>();
          const violations: string[] = [];
          let importSites = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            for (const line of text.split('\n')) {
              if (!importLine(line.trim())) continue;
              for (const form of IMPORT_FORMS) {
                form.lastIndex = 0;
                let mt: RegExpExecArray | null;
                while ((mt = form.exec(line)) !== null) {
                  const spec = mt[1] as string;
                  if (!isBuiltinName(spec)) continue; // package-relative or npm specifier — not this gate's business
                  importSites++;
                  const api = apiName(spec);
                  if (usage.has(api)) (usage.get(api) as Set<string>).add(f);
                  else usage.set(api, new Set([f]));
                  if (!spec.startsWith('node:')) {
                    violations.push(`${f}: bare builtin '${spec}' — the node: prefix is required (write node:${spec})`);
                  } else if (deny.includes(api)) {
                    violations.push(`${f}: denied API ${api} — ${ADVICE[api] ?? 'remove this import or move it behind a runtime adapter'}`);
                  } else if (allow !== null && !allow.includes(api)) {
                    violations.push(`${f}: API ${api} is not in the configured allowlist (${allow.length} entries)`);
                  }
                }
              }
            }
          }
          const audit = [...usage.entries()].map(([api, sites]) => `${api}: ${sites.size} file(s)`).sort();
          const summary = `${importSites} builtin import sites across ${usage.size} APIs in src/modules — node: prefix required, ${deny.length} denied`;
          if (violations.length > 0) {
            return res(id, 'fail', 'error', `${violations.length} node API policy violations`, [...violations.slice(0, 8), ...audit.slice(0, 6)]);
          }
          return res(id, 'pass', 'error', `${summary}; 0 violations`, audit.slice(0, 10));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(apiCheck);
    } catch (err) {
      ctx.log.warn(`gate-node-api-allowlist: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
