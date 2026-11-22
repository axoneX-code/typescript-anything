import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * ci-npm-publish-guard — a pre-publish gate check: verifies the `files`
 * array resolves on disk, walks the `exports` map (or main fallback) and
 * confirms every leaf target exists, validates the engines.node range, and
 * executes `npm publish --dry-run` to size the tarball without contacting
 * the registry.
 */

type Pkg = {
  name?: unknown;
  version?: unknown;
  main?: unknown;
  types?: unknown;
  files?: unknown;
  exports?: unknown;
  engines?: unknown;
};

type Leaf = { subpath: string; condition: string; target: string };

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

async function exists(root: string, rel: string): Promise<boolean> {
  try {
    await fsp.access(path.join(root, rel));
    return true;
  } catch {
    return false;
  }
}

async function resolvesTarget(root: string, target: string): Promise<boolean> {
  const rel = target.replace(/^\.\//, '').replace(/^\./, '');
  const candidates = [rel, `${rel}.js`, `${rel}.d.ts`, path.posix.join(rel, 'index.js'), path.posix.join(rel, 'index.d.ts')];
  for (const cand of candidates) {
    if (cand === '' || cand === '.') continue;
    if (await exists(root, cand)) return true;
  }
  return false;
}

function exportLeaves(exportsValue: unknown): Leaf[] {
  const out: Leaf[] = [];
  const visit = (sub: string, cond: string, v: unknown, depth: number): void => {
    if (typeof v === 'string') {
      out.push({ subpath: sub === '' ? '.' : sub, condition: cond === '' ? 'default' : cond, target: v });
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    for (const [key, val] of Object.entries(v as Record<string, unknown>)) {
      const nextSub = depth === 0 ? (key === '' ? '.' : key) : sub;
      const nextCond = depth === 0 ? cond : key;
      visit(nextSub, nextCond, val, depth + 1);
    }
  };
  visit('', '', exportsValue, 0);
  return out;
}

const m: Module = {
  id: 'ci-npm-publish-guard',
  name: 'Publish Guard',
  category: 'ci',
  description: 'A pre-publish gate check verifying package.json files entries, exports/main targets, and the engines range, plus an `npm publish --dry-run` tarball sizing run.',
  keywords: ['npm', 'publish', 'files', 'exports', 'engines', 'dry-run', 'tarball'],
  features: [
    { id: 'ci-npm-publish-guard:files-check', name: 'Files check', description: 'Verifies every entry of the package.json files array exists on disk; missing entries are hard failures, and a missing files field plus missing .npmignore is a warning about npm default inclusion.', kind: 'check' },
    { id: 'ci-npm-publish-guard:exports-check', name: 'Exports check', description: 'Walks the exports map (subpaths × conditions) or the main fallback, verifies every leaf target resolves on disk (with .js/.d.ts/index fallbacks), and warns on a missing "." entry or missing types coverage.', kind: 'check' },
    { id: 'ci-npm-publish-guard:engine-check', name: 'Engine check', description: 'Validates engines.node as a comparator range (>=, >, <=, <, ~, ^, = followed by a version) and warns when the project ships without any engine pin at all.', kind: 'policy' },
    { id: 'ci-npm-publish-guard:dry-run', name: 'Dry run', description: 'Spawns `npm publish --dry-run --json` (60s timeout, registry untouched) and reports the total tarball file count, flagging anything above the 200-file bloat threshold.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'ci-npm-publish-guard:pre-publish',
      name: 'npm publish guard',
      severity: 'error',
      description: 'Pre-publish checks: files, exports/main targets, engines range, and an npm dry-run tarball sizing.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'ci-npm-publish-guard:pre-publish';
        try {
          const root = gctx.projectRoot;
          const pkgText = gctx.readFileText('package.json');
          if (pkgText === null) return res(id, 'fail', 'error', 'no readable package.json at the project root', []);
          let pkg: Pkg;
          try {
            pkg = JSON.parse(pkgText) as Pkg;
          } catch (err) {
            return res(id, 'fail', 'error', `package.json is not valid JSON (${err instanceof Error ? err.message : String(err)})`, []);
          }
          const details: string[] = [];
          let hard = 0;
          let warns = 0;
          const filesArr = Array.isArray(pkg.files) ? pkg.files.filter((f): f is string => typeof f === 'string' && f.trim() !== '') : [];
          if (filesArr.length === 0) {
            if (await exists(root, '.npmignore')) {
              warns++;
              details.push('files: no `files` field but .npmignore present — tarball selection driven by .npmignore on top of npm defaults');
            } else {
              warns++;
              details.push('files: no `files` field and no .npmignore — the tarball falls back to npm default inclusion; declare files[] to pin the published surface');
            }
          } else {
            for (const f of filesArr) {
              if (await exists(root, f)) details.push(`files: ${f} — present`);
              else {
                hard++;
                details.push(`files: ${f} — MISSING (npm would pack a broken tarball)`);
              }
            }
          }
          if (pkg.exports !== undefined) {
            const leaves = exportLeaves(pkg.exports);
            if (leaves.length === 0) {
              hard++;
              details.push('exports: present but no string targets could be walked — malformed map');
            } else {
              if (!leaves.some((l) => l.subpath === '.') && pkg.main === undefined) {
                warns++;
                details.push('exports: no "." entry — the root import of the package will fail');
              }
              if (!leaves.some((l) => l.condition === 'types') && typeof pkg.types !== 'string') {
                warns++;
                details.push('exports: no types condition and no top-level types field — TypeScript consumers fall back to source');
              }
              for (const l of leaves) {
                if (await resolvesTarget(root, l.target)) continue;
                hard++;
                details.push(`exports: ${l.subpath} (${l.condition}) → '${l.target}' — target MISSING on disk`);
              }
              details.push(`exports: ${leaves.length} leaf target(s) checked across ${new Set(leaves.map((l) => l.subpath)).size} subpath(s)`);
            }
          } else if (typeof pkg.main === 'string' && pkg.main.trim() !== '') {
            if (await resolvesTarget(root, pkg.main)) details.push(`main: '${pkg.main}' — resolves on disk`);
            else {
              hard++;
              details.push(`main: '${pkg.main}' — MISSING on disk`);
            }
          } else {
            warns++;
            details.push('exports: no exports map and no main — the tarball has no resolvable entry point');
          }
          const engines = typeof pkg.engines === 'object' && pkg.engines !== null && !Array.isArray(pkg.engines) ? (pkg.engines as Record<string, unknown>) : {};
          const range = typeof engines['node'] === 'string' ? engines['node'].trim() : '';
          if (!range) {
            warns++;
            details.push('engines: no engines.node — install-time compatibility is unpinned (npm only warns consumers on install)');
          } else if (!/^(?:>=|>|<=|<|~|\^|=)?\s*\d+/.test(range)) {
            hard++;
            details.push(`engines: node range '${range}' does not start with a comparator + version — invalid`);
          } else {
            details.push(`engines: node '${range}' — parses as a comparator range`);
          }
          const dry = await gctx.spawn('npm', ['publish', '--dry-run', '--json'], { cwd: root, timeoutMs: 60000 });
          if (dry.timedOut) {
            warns++;
            details.push('dry run: npm publish --dry-run timed out after 60s — skipped (registry untouched)');
          } else if (dry.code === 0) {
            const total = /total files:\s*(\d+)/i.exec(dry.stdout);
            const count = total ? Number.parseInt(total[1], 10) : null;
            if (count === null) details.push('dry run: npm publish --dry-run exited 0 (file count not reported in output)');
            else if (count > 200) {
              warns++;
              details.push(`dry run: tarball contains ${count} files — above the 200-file bloat threshold`);
            } else {
              details.push(`dry run: tarball contains ${count} files (npm publish --dry-run; the registry is never contacted)`);
            }
          } else {
            warns++;
            details.push(`dry run: npm publish --dry-run exited ${dry.code ?? 'null'} — ${dry.stderr.trim().split('\n').slice(0, 2).join(' / ') || 'no stderr'}`);
          }
          const status: CheckResult['status'] = hard > 0 ? 'fail' : warns > 0 ? 'warn' : 'pass';
          return res(id, status, 'error', `publish guard: ${hard} hard issue(s), ${warns} warning(s) — files, exports, engines, dry run`, details);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
