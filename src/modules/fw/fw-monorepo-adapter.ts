import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-monorepo-adapter — workspace package graph and per-package port gates:
 * builds the internal dependency graph from every non-root package.json,
 * audits each workspace package (tsconfig presence, declared name), reports
 * selective-swap progress (remaining .js sources per package), and detects
 * cycles in the internal dependency graph.
 */

interface PkgInfo {
  dir: string;
  name: string;
  deps: string[];
  tsconfig: boolean;
  js: number;
  ts: number;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function pkgNameOf(text: string): { name: string; deps: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { name: '', deps: [] };
  }
  const pkg = asRecord(parsed);
  const name = pkg && typeof pkg.name === 'string' ? pkg.name : '';
  const deps: string[] = [];
  for (const key of ['dependencies', 'devDependencies']) {
    const sec = pkg ? asRecord(pkg[key]) : null;
    if (sec) deps.push(...Object.keys(sec));
  }
  return { name, deps };
}

function findCycle(edges: Map<string, string[]>): string[] | null {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 1) return [...stack.slice(stack.indexOf(next)), next];
      if (!state.has(next)) {
        const found = visit(next);
        if (found) return found;
      }
    }
    state.set(node, 2);
    stack.pop();
    return null;
  };
  for (const node of edges.keys()) {
    if (!state.has(node)) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
  }
  return null;
}

const analyzer: Analyzer = {
  id: 'fw-monorepo-adapter',
  name: 'Monorepo',
  description: 'Workspace package graph, per-package gates, selective JS->TS swap progress and dependency-cycle detection.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const rootPkg = ctx.files.find((f) => f.path === 'package.json');
    const rootText = rootPkg?.text ?? '';
    let hasWorkspaceMarker = false;
    try {
      const rootParsed = asRecord(JSON.parse(rootText));
      hasWorkspaceMarker = rootParsed !== null && 'workspaces' in rootParsed;
    } catch {
      hasWorkspaceMarker = false;
    }
    if (!hasWorkspaceMarker && ctx.files.some((f) => f.path === 'pnpm-workspace.yaml')) hasWorkspaceMarker = true;
    const pkgFiles = ctx.files.filter((f) => f.path.endsWith('package.json') && f.path !== 'package.json');
    const pkgs: PkgInfo[] = [];
    for (const f of pkgFiles) {
      const dir = f.path.slice(0, f.path.length - 'package.json'.length);
      const info = f.text ? pkgNameOf(f.text) : { name: '', deps: [] };
      const owned = ctx.files.filter((x) => x.path.startsWith(dir));
      pkgs.push({
        dir,
        name: info.name || dir,
        deps: info.deps,
        tsconfig: owned.some((x) => x.path === `${dir}tsconfig.json`),
        js: owned.filter((x) => ['js', 'jsx'].includes(x.ext)).length,
        ts: owned.filter((x) => ['ts', 'tsx'].includes(x.ext)).length,
      });
    }
    if (pkgs.length === 0 && !hasWorkspaceMarker) return findings;
    const names = new Set(pkgs.map((p) => p.name));
    const edges = new Map<string, string[]>();
    for (const p of pkgs) {
      edges.set(p.name, p.deps.filter((d) => names.has(d) && d !== p.name));
    }
    findings.push({
      analyzer: 'fw-monorepo-adapter', file: 'package.json', severity: 'info',
      message: `graph: ${pkgs.length} workspace package(s), ${[...edges.values()].reduce((a, b) => a + b.length, 0)} internal dependency edge(s)${hasWorkspaceMarker ? ', workspace manifest detected' : ''}`,
    });
    for (const p of pkgs) {
      if (!p.name || p.name === p.dir) {
        findings.push({
          analyzer: 'fw-monorepo-adapter', file: `${p.dir}package.json`, severity: 'warn',
          message: 'per pkg: workspace package.json has no "name" — hoisting and internal dep resolution rely on it',
        });
      }
      if (!p.tsconfig) {
        findings.push({
          analyzer: 'fw-monorepo-adapter', file: `${p.dir}tsconfig.json`, severity: 'info',
          message: `per pkg: ${p.dir || '(root)'} has no tsconfig.json — per-package typecheck gates need one (extend the repo base tsconfig)`,
        });
      }
      if (p.js > 0) {
        findings.push({
          analyzer: 'fw-monorepo-adapter', file: `${p.dir}package.json`, severity: 'info',
          message: `selective swap: ${p.name} is ${p.ts}/${p.ts + p.js} ported — ${p.js} .js/.jsx file(s) still to rename; swap this package independently and gate on its own tsconfig`,
        });
      } else if (p.ts > 0) {
        findings.push({
          analyzer: 'fw-monorepo-adapter', file: `${p.dir}package.json`, severity: 'info',
          message: `selective swap: ${p.name} fully ported (${p.ts} TS file(s))`,
        });
      }
    }
    const cycle = findCycle(edges);
    if (cycle) {
      findings.push({
        analyzer: 'fw-monorepo-adapter', file: 'package.json', severity: 'error',
        message: `cycles: internal dependency cycle ${cycle.join(' -> ')} — package-level builds cannot be ordered; break it with an events/interface package`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-monorepo-adapter',
  name: 'Monorepo',
  category: 'fw',
  description:
    'Builds the workspace package graph, runs per-package gates, tracks selective JS->TS swap progress per package, and detects dependency cycles.',
  keywords: ['monorepo', 'workspaces', 'package-graph', 'cycles', 'selective-swap'],
  features: [
    { id: 'fw-monorepo-adapter:graph', name: 'Graph', description: 'Discovers every non-root package.json, reads internal dependencies, and reports the workspace graph with edge counts.', kind: 'analyzer' },
    { id: 'fw-monorepo-adapter:per-pkg', name: 'Per pkg', description: 'Gates each workspace package on a declared name and its own tsconfig.json for per-package typecheck runs.', kind: 'analyzer' },
    { id: 'fw-monorepo-adapter:selective-swap', name: 'Selective swap', description: 'Reports JS->TS port progress per package (remaining .js/.jsx counts) so packages can be swapped independently.', kind: 'report' },
    { id: 'fw-monorepo-adapter:cycles', name: 'Cycles', description: 'DFS over the internal dependency graph errors on cycles with the full path and a suggested break-out package.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-monorepo-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
