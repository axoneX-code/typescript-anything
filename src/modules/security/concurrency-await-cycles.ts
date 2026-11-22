import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-await-cycles — await-graph deadlock detection. AwaitGraph
 * tracks await participants and records edge(a, b) when a awaits b;
 * detectCycle() runs a three-color DFS (WHITE unseen, GRAY on the current
 * path, BLACK finished) and reconstructs the exact cycle path. `ta
 * await-check` builds a synthetic cycle (asserting detection) and an
 * acyclic diamond (asserting a clean pass).
 */

/** Directed await graph with three-color DFS cycle detection. */
export class AwaitGraph {
  private readonly adjacency = new Map<string, string[]>();

  /** track(): register an await participant even before any edge exists. */
  track(x: string): this {
    if (!this.adjacency.has(x)) this.adjacency.set(x, []);
    return this;
  }

  /** edge(): record that a awaits b — the wait-for relation. */
  edge(a: string, b: string): this {
    this.track(a);
    this.track(b);
    const list = this.adjacency.get(a);
    if (list) list.push(b);
    return this;
  }

  nodes(): string[] {
    return [...this.adjacency.keys()];
  }

  /**
   * detectCycle() — dfs-three-colors. Returns the cycle path (…, closing on
   * its first node) or null when the graph is acyclic (acyclic-pass).
   */
  detectCycle(): string[] | null {
    const WHITE = 0;
    const GRAY = 1;
    const BLACK = 2;
    const color = new Map<string, number>();
    for (const node of this.adjacency.keys()) color.set(node, WHITE);
    const stack: string[] = [];
    const visit = (node: string): string[] | null => {
      color.set(node, GRAY);
      stack.push(node);
      for (const next of this.adjacency.get(node) ?? []) {
        const nextColor = color.get(next);
        if (nextColor === GRAY) {
          // back edge to a node on the current path: the cycle report
          const at = stack.indexOf(next);
          return [...stack.slice(at), next];
        }
        if (nextColor === WHITE) {
          const found = visit(next);
          if (found) return found;
        }
        // BLACK: already fully explored, provably acyclic below it
      }
      stack.pop();
      color.set(node, BLACK);
      return null;
    };
    for (const node of this.adjacency.keys()) {
      if (color.get(node) === WHITE) {
        const found = visit(node);
        if (found) return found;
      }
    }
    return null;
  }
}

const awaitCheckCommand: CommandSpec = {
  name: 'await-check',
  summary: 'Verify AwaitGraph cycle detection: a synthetic three-node cycle must be reported; an acyclic diamond must pass clean.',
  usage: 'ta await-check',
  description: 'Builds a -> b -> c -> a (synthetic-cycle) and a root/left/right/leaf diamond, then asserts detection and a clean acyclic pass.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    // synthetic-cycle: a awaits b awaits c awaits a — a real deadlock shape
    const cyclic = new AwaitGraph();
    cyclic.edge('a', 'b').edge('b', 'c').edge('c', 'a');
    const cycle = cyclic.detectCycle();
    // acyclic-pass: diamond with a shared leaf and no back edge
    const acyclic = new AwaitGraph();
    acyclic.edge('root', 'left').edge('root', 'right').edge('left', 'leaf').edge('right', 'leaf');
    const acyclicResult = acyclic.detectCycle();
    const cycleOk = cycle !== null && cycle.length >= 3 && cycle[0] === cycle[cycle.length - 1];
    const ok = cycleOk && acyclicResult === null;
    ctx.log.table([
      { graph: 'cyclic', nodes: cyclic.nodes().join(','), detected: cycle !== null, cycle: cycle ? cycle.join(' -> ') : '' },
      { graph: 'acyclic', nodes: acyclic.nodes().join(','), detected: acyclicResult !== null, cycle: '' },
    ]);
    if (!ok) {
      ctx.log.error(`await-check failed — cycle detected=${String(cycle !== null)} (${cycle ? cycle.join(' -> ') : 'none'}), acyclic detected=${String(acyclicResult !== null)}`);
      return 1;
    }
    ctx.log.info(`await-check passed — synthetic cycle reported (${cycle.join(' -> ')}), acyclic diamond clean`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-await-cycles',
  name: 'Await Cycle Detector',
  category: 'security',
  description: 'AwaitGraph tracking wait-for edges and detecting cycles with a three-color DFS; await-check asserts a synthetic cycle is caught and an acyclic graph passes.',
  keywords: ['concurrency', 'deadlock', 'cycle', 'graph', 'dfs', 'await'],
  features: [
    { id: 'concurrency-await-cycles:dfs-three-colors', name: 'DFS three colors', description: 'WHITE/GRAY/BLACK depth-first search: GRAY marks the live path, BLACK marks provably-finished nodes.', kind: 'utility' },
    { id: 'concurrency-await-cycles:cycle-report', name: 'Cycle report', description: 'On detection, the exact node path is returned, closing on the node that closes the loop.', kind: 'utility' },
    { id: 'concurrency-await-cycles:acyclic-pass', name: 'Acyclic pass', description: 'Graphs without back edges return null — the diamond case await-check asserts stays clean.', kind: 'command' },
    { id: 'concurrency-await-cycles:synthetic-cycle', name: 'Synthetic cycle', description: 'await-check builds a -> b -> c -> a and requires the detector to report it, not just return a boolean.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(awaitCheckCommand);
  },
};

export default m;
