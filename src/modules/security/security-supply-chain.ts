import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

/**
 * security-supply-chain — lockfile integrity gate. The sha256 of
 * package-lock.json is recorded in .ta/lockfile-baseline.json on the first
 * run (baseline-create); every later gate compares against it and errors
 * with "lockfile changed since baseline" on drift (drift-error). Dependency
 * bookkeeping (dep-count) compares lockfile package entries against the
 * package.json dependency sections so new/undeclared entries surface in
 * every report, not only on drift days.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface DepCounts {
  declared: number;
  lockEntries: number;
  undeclared: number;
  undeclaredSample: string[];
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** dep-count: lockfile package entries vs the package.json dependency sections. */
function countDeps(pkgText: string | null, lockText: string | null): DepCounts {
  const out: DepCounts = { declared: 0, lockEntries: 0, undeclared: 0, undeclaredSample: [] };
  let pkg: Record<string, unknown> = {};
  let lock: Record<string, unknown> = {};
  try {
    if (pkgText) pkg = JSON.parse(pkgText) as Record<string, unknown>;
  } catch {
    return out;
  }
  try {
    if (lockText) lock = JSON.parse(lockText) as Record<string, unknown>;
  } catch {
    return out;
  }
  const declared = new Set<string>();
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const) {
    const sec = pkg[section];
    if (isPlainRecord(sec)) {
      for (const k of Object.keys(sec)) declared.add(k);
    }
  }
  out.declared = declared.size;
  const names = new Set<string>();
  const packages = lock['packages'];
  if (isPlainRecord(packages)) {
    for (const key of Object.keys(packages)) {
      if (!key) continue; // '' is the lockfile root entry, not a dependency
      const tail = key.lastIndexOf('node_modules/');
      names.add(tail >= 0 ? key.slice(tail + 'node_modules/'.length) : key);
    }
  } else {
    const deps = lock['dependencies'];
    if (isPlainRecord(deps)) {
      for (const k of Object.keys(deps)) names.add(k);
    }
  }
  out.lockEntries = names.size;
  const undeclared = [...names].filter((n) => !declared.has(n)).sort();
  out.undeclared = undeclared.length;
  out.undeclaredSample = undeclared.slice(0, 5);
  return out;
}

const m: Module = {
  id: 'security-supply-chain',
  name: 'Supply Chain Lockfile Gate',
  category: 'security',
  description: 'Hashes package-lock.json (sha256), baselines it on first run, and errors on any later drift; also counts lockfile entries against package.json dependencies.',
  keywords: ['supply-chain', 'lockfile', 'sha256', 'baseline', 'drift', 'security'],
  features: [
    { id: 'security-supply-chain:lock-hash', name: 'Lock hash', description: 'Computes the sha256 digest of package-lock.json on every gate run.', kind: 'detector' },
    { id: 'security-supply-chain:baseline-create', name: 'Baseline create', description: 'First run writes .ta/lockfile-baseline.json with the trusted digest and dependency counts.', kind: 'check' },
    { id: 'security-supply-chain:drift-error', name: 'Drift error', description: 'Any digest mismatch after baselining fails the gate with "lockfile changed since baseline".', kind: 'check' },
    { id: 'security-supply-chain:dep-count', name: 'Dep count', description: 'Compares lockfile package entries against package.json dependencies and reports new/undeclared entries.', kind: 'detector' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'security-supply-chain:lockfile-baseline',
      name: 'Lockfile baseline drift',
      severity: 'error',
      description: 'Compares the current package-lock.json digest against the recorded baseline and reports dependency counts.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'security-supply-chain:lockfile-baseline';
        try {
          const lockText = gctx.readFileText('package-lock.json');
          if (lockText === null) return res(id, 'skip', 'error', 'no package-lock.json — supply-chain baseline skipped', []);
          const pkgText = gctx.readFileText('package.json');
          const digest = createHash('sha256').update(lockText, 'utf8').digest('hex'); // lock-hash
          const counts = countDeps(pkgText, lockText); // dep-count
          const baselinePath = path.join(gctx.config.artifactsDir, 'lockfile-baseline.json');
          let baseline: { sha256?: unknown; lockEntries?: unknown } | null = null;
          try {
            const raw = JSON.parse(await fsp.readFile(baselinePath, 'utf8')) as Record<string, unknown>;
            baseline = { sha256: raw['sha256'], lockEntries: raw['lockEntries'] };
          } catch {
            baseline = null;
          }
          if (baseline === null) {
            // baseline-create: first run records the trusted snapshot; nothing to compare yet.
            const doc = {
              sha256: digest,
              lockEntries: counts.lockEntries,
              declaredDeps: counts.declared,
              createdAt: new Date().toISOString(),
              note: 'trusted lockfile snapshot — created on first run; later gates compare against it (drift-error)',
            };
            await fsp.mkdir(path.dirname(baselinePath), { recursive: true });
            await fsp.writeFile(baselinePath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
            return res(id, 'pass', 'error', `baseline created — lockfile sha256 ${digest.slice(0, 12)} recorded for future drift detection`, [
              `${counts.lockEntries} lockfile packages vs ${counts.declared} package.json deps (dep-count)`,
              `undeclared/new entries: ${counts.undeclared}${counts.undeclaredSample.length ? ` (e.g. ${counts.undeclaredSample.join(', ')})` : ''}`,
            ]);
          }
          const old = typeof baseline.sha256 === 'string' ? baseline.sha256 : '';
          const oldEntries = typeof baseline.lockEntries === 'number' ? baseline.lockEntries : counts.lockEntries;
          if (old !== digest) {
            // drift-error: the lockfile is no longer the artifact that was reviewed.
            return res(id, 'fail', 'error', 'lockfile changed since baseline', [
              `baseline sha256 ${old.slice(0, 12)} vs current ${digest.slice(0, 12)} — re-review the dependency change, then delete ${baselinePath} to re-baseline`,
              `lockfile packages ${oldEntries} -> ${counts.lockEntries}; package.json declares ${counts.declared}; undeclared entries now ${counts.undeclared}`,
            ]);
          }
          return res(id, 'pass', 'error', `lockfile unchanged since baseline (sha256 ${digest.slice(0, 12)}) — ${counts.lockEntries} lockfile packages, ${counts.declared} declared deps`, [
            `undeclared entries vs package.json deps (dep-count): ${counts.undeclared}${counts.undeclaredSample.length ? ` (e.g. ${counts.undeclaredSample.join(', ')})` : ''}`,
          ]);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
