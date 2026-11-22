import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * swap-peer-policy — the peer dependency policy for a swap: required
 * peers must be declared, optional peers (peerDependenciesMeta) are
 * tolerated when absent, every peer range must be parseable (no
 * wildcards), and a peer that also appears in dependencies with a
 * different major is a conflict.
 */

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function strMap(v: unknown): Record<string, string> {
  if (!isRecord(v)) return {};
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) if (typeof val === 'string') out[k] = val;
  return out;
}

function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string') : [];
}

interface Policy { require: string[]; forbid: string[] }

/** Policy from config: swap.peerPolicy = { require: [...], forbid: [...] }. */
function readPolicy(raw: Record<string, unknown>): Policy {
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  const p = swap !== undefined && isRecord(swap['peerPolicy']) ? swap['peerPolicy'] : undefined;
  return {
    require: stringList(p?.['require']),
    forbid: stringList(p?.['forbid']),
  };
}

/** First x.y.z literal in a range, or null when the range has no version digits. */
function majorOf(range: string): number | null {
  const m = /\d+\.\d+\.\d+/.exec(range);
  if (m === null) return null;
  return Number.parseInt((m[0] ?? '').split('.')[0] ?? '0', 10);
}

const peerCheck: GateCheck = {
  id: 'swap-peer-policy:peers',
  name: 'Peer dependency policy',
  severity: 'error',
  description: 'Validates the peer dependency surface of a swap: required peers present, optional peers tolerated, ranges parseable, peer/dependency conflicts detected.',
  run(gctx: GateContext): CheckResult {
    const id = 'swap-peer-policy:peers';
    try {
      const pkgText = gctx.readFileText('package.json');
      if (pkgText === null) {
        return { check: id, status: 'skip', severity: 'warn', summary: 'no package.json — peer policy check skipped', details: [] };
      }
      let pkg: Record<string, unknown>;
      try {
        pkg = JSON.parse(pkgText) as Record<string, unknown>;
      } catch {
        return { check: id, status: 'fail', severity: 'warn', summary: 'package.json is not valid JSON', details: [] };
      }
      const peers = strMap(pkg['peerDependencies']);
      const deps = strMap(pkg['dependencies']);
      const meta = isRecord(pkg['peerDependenciesMeta']) ? pkg['peerDependenciesMeta'] : {};
      const policy = readPolicy(gctx.config.raw);
      const details: string[] = [];
      let failing = false;
      let warning = false;

      for (const name of policy.require) { // peers: required by policy
        if (!(name in peers)) { failing = true; details.push(`required peer '${name}' is not declared in peerDependencies`); }
      }
      for (const [name, m] of Object.entries(meta)) { // optional: meta marking
        if (isRecord(m) && m['optional'] === true) {
          if (policy.require.includes(name)) { warning = true; details.push(`peer '${name}' is policy-required but marked optional in peerDependenciesMeta — contradiction`); }
          else details.push(`optional peer '${name}' tolerated: absence will not fail the gate`);
        }
      }
      for (const [name, range] of Object.entries(peers)) { // ranges + conflicts
        if (range === '*') { warning = true; details.push(`peer '${name}' uses range '*': any version satisfies — pin a range (ranges)`); continue; }
        if (!/\d/.test(range)) { failing = true; details.push(`peer '${name}' range '${range}' has no version digits — unparseable (ranges)`); continue; }
        if (policy.forbid.includes(name)) { failing = true; details.push(`forbidden peer '${name}' is declared (${policy.forbid.join(', ')})`); }
        if (name in deps) { // conflicts: same name as a direct dependency
          const peerMajor = majorOf(range);
          const depMajor = majorOf(deps[name] ?? '');
          if (peerMajor !== null && depMajor !== null && peerMajor !== depMajor) {
            failing = true;
            details.push(`conflict: '${name}' is a peer (major ${peerMajor}) and a direct dependency (major ${depMajor}) — majors disagree`);
          } else {
            warning = true;
            details.push(`conflict risk: '${name}' is both a peer and a direct dependency — peers should not be installed by the swapper`);
          }
        }
      }
      if (details.length === 0) {
        const n = Object.keys(peers).length;
        return {
          check: id, status: 'pass', severity: 'error',
          summary: n === 0 ? 'no peer dependencies declared — empty peer surface documented (peers: 0)' : `peer policy ok: ${n} peer(s) declared, ranges parseable, no conflicts`,
          details: n === 0 ? ['peerDependencies is empty; declared empty on purpose — nothing to enforce'] : [],
        };
      }
      const status: CheckResult['status'] = failing ? 'fail' : 'warn';
      return {
        check: id, status, severity: 'error',
        summary: `peer policy ${status}: ${Object.keys(peers).length} peer(s), ${details.length} finding(s) (required=${policy.require.length}, forbidden=${policy.forbid.length})`,
        details: details.slice(0, 20),
      };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'swap-peer-policy',
  name: 'Peer Policy',
  category: 'swap',
  description: 'Gate check for the peer dependency surface of a swap: required peers must be present, optional peers are tolerated, ranges must be parseable, and peer/dependency major conflicts are flagged.',
  keywords: ['peer', 'dependencies', 'policy', 'gate', 'semver'],
  features: [
    { id: 'swap-peer-policy:peers', name: 'Peers', description: 'Every peer named in swap.peerPolicy.require must appear in peerDependencies; missing ones fail the check.', kind: 'check' },
    { id: 'swap-peer-policy:optional', name: 'Optional', description: 'Peers marked optional in peerDependenciesMeta are tolerated when absent, and a policy-required peer marked optional is reported as a contradiction.', kind: 'policy' },
    { id: 'swap-peer-policy:ranges', name: 'Ranges', description: 'Peer ranges are validated: a wildcard \'*\' warns, a range with no version digits fails as unparseable.', kind: 'check' },
    { id: 'swap-peer-policy:conflicts', name: 'Conflicts', description: 'A name declared both as peer and as a direct dependency is flagged; disagreeing majors between the two fail the check outright.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerCheck(peerCheck);
  },
};

export default m;
