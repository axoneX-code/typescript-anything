import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { appendJsonl, nowIso } from '../../util.js';

/**
 * cache-invalidate-graph — exported DepGraph<T>: addEdge(importer,
 * imported) builds a reverse edge index; dependentsOf(node) is a BFS with a
 * visited set (cycle-safe); invalidate(nodes) marks every transitive
 * dependent. `ta graph-check` proves the cascade over a diamond graph, and a
 * watch:change hook invalidates changed files in the shared store graph.
 */

export class DepGraph<T> {
  private nodesSet = new Set<T>();
  private importers = new Map<T, Set<T>>();               // imported → set of importers
  private invalid = new Set<T>();

  addNode(node: T): void {
    this.nodesSet.add(node);
  }

  addEdge(importer: T, imported: T): void {
    this.nodesSet.add(importer);
    this.nodesSet.add(imported);
    const set = this.importers.get(imported) ?? new Set<T>();
    set.add(importer);
    this.importers.set(imported, set);
  }

  /** Transitive importers of node via BFS with a visited set — cycle-safe. */
  dependentsOf(node: T): T[] {
    const visited = new Set<T>([node]);
    const out: T[] = [];
    const queue: T[] = [node];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      for (const imp of this.importers.get(cur) ?? []) {
        if (visited.has(imp)) continue;
        visited.add(imp);
        out.push(imp);
        queue.push(imp);
      }
    }
    return out;
  }

  /** Invalidate the seeds plus every transitive dependent; returns all hit nodes. */
  invalidate(nodes: readonly T[]): T[] {
    const all = new Set<T>(nodes);
    for (const n of nodes) for (const d of this.dependentsOf(n)) all.add(d);
    for (const n of all) this.invalid.add(n);
    return [...all];
  }

  isValid(node: T): boolean {
    return !this.invalid.has(node);
  }

  nodeCount(): number {
    return this.nodesSet.size;
  }

  reset(): void {
    this.invalid.clear();
  }
}

const graphCheckCommand: CommandSpec = {
  name: 'graph-check',
  summary: 'DepGraph self-test: a diamond graph cascades invalidation from the shared leaf to the app, and a cycle terminates via the visited set.',
  usage: 'ta graph-check',
  run: async (_args, ctx: CliContext) => {
    const failures: string[] = [];

    const g = new DepGraph<string>();
    // diamond: app imports left and right; both import shared; extra is unrelated
    g.addEdge('app', 'left');
    g.addEdge('app', 'right');
    g.addEdge('left', 'shared');
    g.addEdge('right', 'shared');
    g.addNode('extra');
    if (g.nodeCount() !== 5) failures.push(`edges-add: expected 5 nodes, saw ${g.nodeCount()}`);

    const deps = g.dependentsOf('shared').sort();
    if (deps.join(',') !== 'app,left,right') failures.push(`dependents-bfs: expected app,left,right — saw ${deps.join(',')}`);

    const hit = g.invalidate(['shared']);
    if (hit.sort().join(',') !== 'app,left,right,shared') failures.push(`cascade: expected app,left,right,shared — saw ${hit.sort().join(',')}`);
    for (const n of ['app', 'left', 'right', 'shared']) {
      if (g.isValid(n)) failures.push(`cascade: ${n} should be invalid after invalidating shared`);
    }
    if (!g.isValid('extra')) failures.push('cascade: unrelated node extra was invalidated');

    // cycle-safe: x imports y, y imports x, z imports x — BFS must terminate
    const cyc = new DepGraph<string>();
    cyc.addEdge('x', 'y');
    cyc.addEdge('y', 'x');
    cyc.addEdge('z', 'x');
    const cdeps = cyc.dependentsOf('x').sort();
    if (cdeps.join(',') !== 'y,z') failures.push(`cycle-safe: dependentsOf(x) should terminate with y,z — saw ${cdeps.join(',')}`);
    const chit = cyc.invalidate(['x']);
    if (chit.sort().join(',') !== 'x,y,z') failures.push(`cycle-safe: invalidate(x) should cover x,y,z — saw ${chit.sort().join(',')}`);

    ctx.log.table([
      { graph: 'diamond', nodes: '5', dependents: deps.join(','), invalidated: String(hit.length), ok: failures.length === 0 ? 'yes' : 'no' },
      { graph: 'cycle', nodes: '3', dependents: cdeps.join(','), invalidated: String(chit.length), ok: failures.length === 0 ? 'yes' : 'no' },
    ]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('dependency graph self-test passed: BFS dependents, cycle-safe traversal, diamond cascade invalidation');
    return 0;
  },
};

const m: Module = {
  id: 'cache-invalidate-graph',
  name: 'Invalidation Graph',
  category: 'watch',
  description: 'Exports DepGraph, an importer→imported edge graph whose dependentsOf BFS is cycle-safe and whose invalidate() cascades through every transitive dependent, proven by `ta graph-check`.',
  keywords: ['cache', 'invalidation', 'graph', 'bfs', 'cycle', 'dependents'],
  features: [
    { id: 'cache-invalidate-graph:edges-add', name: 'Edge building', description: 'addNode/addEdge(importer, imported) maintain a reverse edge index so dependents are one lookup away.', kind: 'utility' },
    { id: 'cache-invalidate-graph:dependents-bfs', name: 'Dependents BFS', description: 'dependentsOf(node) walks importers transitively breadth-first, returning the full dependent set.', kind: 'utility' },
    { id: 'cache-invalidate-graph:cycle-safe', name: 'Cycle safe', description: 'A visited set makes traversal terminate on import cycles (x⇄y) while still reporting every distinct dependent.', kind: 'utility' },
    { id: 'cache-invalidate-graph:cascade-verify', name: 'Cascade verify', description: '`ta graph-check` invalidates the shared leaf of a diamond and asserts left, right, and app all flip invalid while the unrelated node stays valid.', kind: 'command' },
    { id: 'cache-invalidate-graph:change-hook', name: 'Change invalidation hook', description: 'A watch:change handler invalidates the changed files in the shared store graph and journals the cascade size to .ta/invalidate-log.jsonl.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCommand(graphCheckCommand);
    ctx.on('watch:change', async (payload) => {
      try {
        const p = (payload ?? {}) as { files?: unknown };
        const files = Array.isArray(p.files) ? p.files.map(String) : [];
        if (files.length === 0) return;
        const graph = ctx.store.get<DepGraph<string>>('cache-invalidate-graph:graph') ?? new DepGraph<string>();
        for (const f of files) graph.addNode(f);
        const hit = graph.invalidate(files);
        ctx.store.set('cache-invalidate-graph:graph', graph);
        await appendJsonl(path.join(ctx.config.artifactsDir, 'invalidate-log.jsonl'), { ts: nowIso(), files, invalidated: hit.length });
      } catch { /* invalidation journaling is best-effort */ }
    });
  },
};

export default m;
