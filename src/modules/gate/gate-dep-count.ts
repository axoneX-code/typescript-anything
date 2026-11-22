import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Parse package.json into a record without throwing. */
function parsePackage(gctx: GateContext): { pkg: Record<string, unknown> | null; broken: boolean } {
  const text = gctx.readFileText('package.json');
  if (text === null) return { pkg: null, broken: false };
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return { pkg: null, broken: true };
    return { pkg: v as Record<string, unknown>, broken: false };
  } catch {
    return { pkg: null, broken: true };
  }
}

const LOCKFILES: readonly string[] = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb'];

/** Names of a dependencies-style field; isObj false when the field has a non-object value. */
function keyCount(v: unknown): { names: string[]; isObj: boolean } {
  if (v === undefined || v === null) return { names: [], isObj: true };
  if (typeof v === 'object' && !Array.isArray(v)) return { names: Object.keys(v as Record<string, unknown>), isObj: true };
  return { names: [], isObj: false };
}

const m: Module = {
  id: 'gate-dep-count',
  name: 'Zero-Dependency Gate',
  category: 'gate',
  description: 'Asserts the runtime dependency surface of package.json stays empty so the tool remains zero-dep, while allowing dev-only tooling.',
  keywords: ['dependencies', 'package-json', 'zero-dep', 'supply-chain'],
  features: [
    { id: 'gate-dep-count:zero-dep-assert', name: 'Zero-dep assertion', description: 'The dependencies field must be absent or an empty object — any runtime dependency trips the gate.', kind: 'check' },
    { id: 'gate-dep-count:runtime-only-scope', name: 'Runtime-only scope', description: 'Only runtime-affecting fields are judged: dependencies plus optionalDependencies; peers are reported as informational.', kind: 'check' },
    { id: 'gate-dep-count:dev-allowance', name: 'Dev allowance', description: 'devDependencies are build-time tooling and are listed but never counted against the zero-dep assertion.', kind: 'check' },
    { id: 'gate-dep-count:lockfile-note', name: 'Lockfile note', description: 'Detects which lockfile pins the dev tooling tree and notes its absence as a warning.', kind: 'check' },
  ],
  register(ctx) {
    const runtimeCheck: GateCheck = {
      id: 'gate-dep-count:runtime',
      name: 'Runtime dependency audit',
      severity: 'warn',
      description: 'dependencies (and optionalDependencies) must be empty; the shipped tool must stay zero-dep.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-dep-count:runtime';
        try {
          const { pkg, broken } = parsePackage(gctx);
          if (pkg === null && !broken) return res(id, 'skip', 'warn', 'no package.json — nothing to audit', []);
          if (pkg === null) return res(id, 'fail', 'warn', 'package.json is not valid JSON', []);
          const deps = keyCount(pkg.dependencies);
          const optional = keyCount(pkg.optionalDependencies);
          const peers = keyCount(pkg.peerDependencies);
          if (!deps.isObj || !optional.isObj) {
            return res(id, 'fail', 'warn', 'dependencies fields are malformed (expected objects)', []);
          }
          const offenders = [...deps.names, ...optional.names];
          const details: string[] = [];
          if (peers.names.length > 0) {
            details.push(`peerDependencies (informational, not runtime): ${peers.names.join(', ')}`);
          }
          if (offenders.length > 0) {
            details.push(`runtime dependencies: ${offenders.slice(0, 10).join(', ')}${offenders.length > 10 ? ` (+${offenders.length - 10} more)` : ''}`);
            return res(id, 'fail', 'warn', `${offenders.length} runtime dependencies — zero-dep assertion violated (runtime-only-scope)`, details);
          }
          return res(id, 'pass', 'warn', 'runtime dependencies: none — zero-dep assertion holds', details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const devCheck: GateCheck = {
      id: 'gate-dep-count:dev',
      name: 'Dev tooling and lockfile',
      severity: 'warn',
      description: 'Lists devDependencies (allowed) and notes whether a lockfile pins them.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-dep-count:dev';
        try {
          const { pkg, broken } = parsePackage(gctx);
          if (pkg === null && !broken) return res(id, 'skip', 'warn', 'no package.json — dev tooling audit skipped', []);
          if (pkg === null) return res(id, 'fail', 'warn', 'package.json is not valid JSON', []);
          const dev = keyCount(pkg.devDependencies);
          const details: string[] = [];
          if (dev.names.length > 0) {
            details.push(`devDependencies (${dev.names.length}, dev-allowance): ${dev.names.slice(0, 10).join(', ')}`);
          } else {
            details.push('no devDependencies — building requires only the TypeScript compiler');
          }
          let lockfile: string | null = null;
          try {
            const found = gctx.listFiles('.', (rel) => LOCKFILES.includes(rel));
            lockfile = found.length > 0 ? found[0] ?? null : null;
          } catch {
            lockfile = null;
          }
          if (lockfile === null) {
            return res(id, 'warn', 'warn', 'no lockfile — run npm install to pin the dev tooling tree (lockfile-note)', details);
          }
          details.push(`lockfile present: ${lockfile}`);
          return res(id, 'pass', 'warn', `dev tooling pinned (${lockfile})`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(runtimeCheck);
    ctx.registerCheck(devCheck);
  },
};

export default m;
