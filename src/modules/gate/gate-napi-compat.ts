import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-napi-compat — N-API version compatibility. Detects native addons
 * (binding.gyp, .node binaries, napi_versions), maps the Node engines
 * range onto the Node-API version matrix and the NODE_MODULE_VERSION ABI
 * table, and hands out concrete advice when a package ships native code
 * without the N-API guarantees. Pure-TypeScript projects skip with an
 * explicit reason — not applicable is a state, not an error.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

/** Conservative minimum Node versions per Node-API version (Node-API matrix, majors only). */
const NAPI_MIN: Readonly<Record<string, string>> = {
  '1': '8.0.0', '2': '8.3.0', '3': '8.10.0', '4': '10.0.0',
  '5': '10.17.0', '6': '10.20.0', '8': '12.22.0', '9': '22.0.0',
};

/** NODE_MODULE_VERSION per Node major — the ABI an addon binary is welded to. */
const ABI: Readonly<Record<number, number>> = {
  8: 57, 10: 64, 12: 72, 14: 83, 16: 93, 18: 108, 20: 115, 22: 127,
};

function minMajor(range: string): number {
  const mt = />=\s*v?(\d+)/.exec(range);
  return mt !== null ? Number(mt[1]) : 0;
}

function majorsFrom(range: string): number[] {
  const lo = minMajor(range);
  const hi = /\|\|/.test(range)
    ? Math.max(...(range.split('||').map((part) => Number(/(\d+)/.exec(part)?.[1] ?? 0))))
    : 24;
  const out: number[] = [];
  for (let v = lo; v <= hi; v++) if (ABI[v] !== undefined) out.push(v);
  return out;
}

const m: Module = {
  id: 'gate-napi-compat',
  name: 'NAPI Compat Gate',
  category: 'gate',
  description: 'Checks native addons for Node-API version compatibility: declared NAPI versions against the engines range, ABI coverage per Node major, and concrete remediation advice.',
  keywords: ['napi', 'node-api', 'abi', 'native', 'engines', 'gate'],
  features: [
    { id: 'gate-napi-compat:version-scan', name: 'Version scan', description: 'Finds declared NAPI versions from binding.gyp NAPI_VERSION defines and package.json napi_versions (prebuild convention).', kind: 'check' },
    { id: 'gate-napi-compat:engines-map', name: 'Engines map', description: 'Maps the engines.node range onto the Node-API version matrix — every declared NAPI version must exist in every supported Node.', kind: 'check' },
    { id: 'gate-napi-compat:abi-table', name: 'ABI table', description: 'Cross-references NODE_MODULE_VERSION per supported Node major so ABI-locked binaries without N-API are visible.', kind: 'check' },
    { id: 'gate-napi-compat:advice', name: 'Remediation advice', description: 'Every finding ships a concrete fix: declare napi_versions, raise engines to >=12.22.0, or rebuild per ABI.', kind: 'check' },
  ],
  register(ctx) {
    const napiCheck: GateCheck = {
      id: 'gate-napi-compat:run',
      name: 'N-API compatibility run',
      severity: 'warn',
      description: 'Audits native addon N-API version and ABI compatibility against the declared engines range.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-napi-compat:run';
        try {
          const pkgText = gctx.readFileText('package.json');
          const gypText = gctx.readFileText('binding.gyp');
          const nodeFiles = gctx.listFiles('.', (rel) => rel.endsWith('.node'));
          let pkg: Record<string, unknown> | null = null;
          if (pkgText !== null) {
            try {
              const v: unknown = JSON.parse(pkgText);
              pkg = typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
            } catch {
              pkg = null;
            }
          }
          const hasNative = gypText !== null || nodeFiles.length > 0 ||
            (pkg !== null && (pkg.binary !== undefined || pkg.napi_versions !== undefined));
          if (!hasNative) {
            return res(id, 'skip', 'warn', 'no native addon detected (no binding.gyp, .node binaries, binary, or napi_versions) — N-API compatibility not applicable', []);
          }
          // version-scan: NAPI_VERSION defines in gyp + napi_versions in package.json
          const versions: number[] = [];
          if (pkg !== null && Array.isArray(pkg.napi_versions)) {
            for (const v of pkg.napi_versions) if (typeof v === 'number') versions.push(v);
          }
          if (gypText !== null) {
            for (const mt of gypText.matchAll(/NAPI_VERSION['"]?\s*[:=]\s*['"]?(\d+)/g)) versions.push(Number(mt[1]));
          }
          const engines = pkg !== null && typeof pkg.engines === 'object' && pkg.engines !== null
            ? String((pkg.engines as Record<string, unknown>).node ?? '') : '';
          const majors = engines !== '' ? majorsFrom(engines) : [];
          if (versions.length === 0) {
            return res(id, 'warn', 'warn', 'native addon declares no N-API version — binary is ABI-locked, every Node major needs its own build', [
              ...(majors.length > 0 ? [`engines '${engines}' spans ABI majors ${majors.join(', ')} (modules ${majors.map((v) => ABI[v]).join(', ')})`] : ['no engines.node range declared — supported ABIs are unknown']),
              'advice: declare "napi_versions": [8] (or NAPI_VERSION define) and rebuild against the stable Node-API surface',
            ]);
          }
          // engines-map + abi: every declared version must predate the oldest supported Node
          const problems: string[] = [];
          const highest = Math.max(...versions);
          const needed = NAPI_MIN[String(highest)] ?? '0.0.0';
          for (const v of versions) {
            const min = NAPI_MIN[String(v)];
            if (min === undefined) problems.push(`unknown Node-API version ${v} — only 1..6,8,9 are in the matrix`);
          }
          if (engines !== '' && minMajor(engines) > 0) {
            const lo = minMajor(engines);
            const [needMajor] = needed.split('.').map(Number);
            if (lo < (needMajor ?? 0)) {
              problems.push(`engines '${engines}' starts at Node ${lo} but Node-API ${highest} needs >= ${needed} — pre-NAPI versions crash at load`);
            }
          } else {
            problems.push('no engines.node range declared — N-API floor cannot be verified (advice: declare engines.node)');
          }
          if (majors.length > 0) {
            const abiList = majors.map((v) => `Node ${v} (modules ${ABI[v]})`).join(', ');
            const stable = versions.includes(8);
            const verdict = stable ? `napi_versions [${versions.join(', ')}] keep one binary stable across ${abiList}` : `no NAPI 8 in [${versions.join(', ')}] — ABI table requires per-major rebuilds: ${abiList}`;
            if (!stable) problems.push(`advice: bump napi_versions to include 8 (Node >= 12.22) — then one binary covers every ABI above`);
          }
          if (problems.length > 0) {
            return res(id, 'warn', 'warn', `${problems.length} N-API compatibility findings (versions [${versions.join(', ')}], engines '${engines}')`, problems.slice(0, 8));
          }
          return res(id, 'pass', 'warn', `Node-API ${versions.join(', ')} compatible with engines '${engines}' — ABI stable across ${majors.join(', ')}`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(napiCheck);
    } catch (err) {
      ctx.log.warn(`gate-napi-compat: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
