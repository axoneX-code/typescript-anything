import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { walkFiles, writeJson, nowIso } from '../../util.js';

/** Matches `from 'x'` (import/export-from), `require('x')`, and dynamic `import('x')`. */
const EDGE_RES: RegExp[] = [
  /\bfrom\s*['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
];

function isRelative(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../');
}

/** Resolve a relative specifier to a file in the scanned set (NodeNext .js -> .ts). */
function resolveSpec(dir: string, spec: string, present: Set<string>): string | null {
  const base = path.resolve(dir, spec);
  const noJs = base.replace(/\.js$/, '');
  const candidates = [noJs + '.ts', noJs + '.tsx', noJs + '.mts', noJs + '.cts', noJs + '/index.ts'];
  if (base.endsWith('.ts')) candidates.unshift(base);
  for (const c of candidates) if (present.has(c)) return c;
  return null;
}

/** Tarjan SCC over the import graph — DFS-based cycle detection. */
function tarjan(nodes: string[], adj: Map<string, Set<string>>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];
  let counter = 0;
  const strongconnect = (v: string): void => {
    index.set(v, counter);
    low.set(v, counter);
    counter++;
    stack.push(v);
    onStack.add(v);
    for (const w of adj.get(v) ?? []) {
      if (!index.has(w)) {
        strongconnect(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, index.get(w)!));
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      sccs.push(comp);
    }
  };
  for (const v of nodes) if (!index.has(v)) strongconnect(v);
  return sccs;
}

const importsCommand: CommandSpec = {
  name: 'imports',
  summary: 'Build the local import graph, detect cycles (DFS/Tarjan SCC), write .ta/imports.json.',
  description:
    'Extracts edges from every `from \'./x.js\'`, `require(\'./x\')`, and dynamic `import(\'./x\')` in TypeScript sources under the entry dir, resolves them NodeNext-style (.js -> .ts), then runs Tarjan strongly-connected-components to find import cycles. Prints each cycle as a chain and writes the full {nodes, edges, cycles} graph to .ta/imports.json.',
  usage: 'ta imports',
  run: async (_args, ctx: CliContext) => {
    const root = ctx.config.entry;
    const files = (await walkFiles(root)).filter((f) => f.ext === 'ts' || f.ext === 'tsx' || f.ext === 'mts');
    const present = new Set(files.map((f) => path.join(root, f.path)));

    const adj = new Map<string, Set<string>>();
    const nodes: string[] = [];
    const edges: Array<{ from: string; to: string }> = [];
    let unresolved = 0;
    for (const f of files) {
      const id = f.path.replace(/\.(ts|tsx|mts)$/, '');
      nodes.push(id);
      adj.set(id, adj.get(id) ?? new Set<string>());
      const text = (f.text ?? '').replace(/\/\/[^\n]*/g, '');
      const dir = path.dirname(path.join(root, f.path));
      for (const re of EDGE_RES) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          const spec = m[1]!;
          if (!isRelative(spec)) continue;
          const resolved = resolveSpec(dir, spec, present);
          if (!resolved) { unresolved++; continue; }
          const target = path.relative(root, resolved).replaceAll('\\', '/').replace(/\.(ts|tsx|mts)$/, '');
          adj.get(id)!.add(target);
          edges.push({ from: id, to: target });
        }
      }
    }
    nodes.sort();

    const sccs = tarjan(nodes, adj);
    const cycles = sccs.filter((comp) => comp.length > 1 || (comp.length === 1 && adj.get(comp[0]!)?.has(comp[0]!)));

    await writeJson(path.join(ctx.config.artifactsDir, 'imports.json'), {
      generatedAt: nowIso(),
      root,
      nodes,
      edges,
      unresolved,
      cycles,
    });

    if (cycles.length) {
      ctx.log.table(cycles.map((c, i) => ({ cycle: `#${i + 1}`, members: c.length, chain: [...c, c[0]].join(' -> ') })));
      ctx.log.warn(`${cycles.length} import cycle(s) detected across ${cycles.reduce((a, c) => a + c.length, 0)} files`);
    } else {
      ctx.log.info(`no import cycles detected — ${nodes.length} nodes, ${edges.length} edges, ${unresolved} unresolved specifier(s)`);
    }
    return 0;
  },
};

const m: Module = {
  id: 'metrics-import-graph',
  name: 'Import Graph',
  category: 'report',
  description: 'Builds the relative import graph across TypeScript sources, detects cycles with Tarjan SCC, and reports them as member chains plus a JSON graph artifact.',
  keywords: ['imports', 'graph', 'cycles', 'tarjan', 'dependencies', 'architecture'],
  features: [
    { id: 'metrics-import-graph:edge-extract', name: 'Edge extraction', description: 'Edges come from `from \'./x.js\'` (import and re-export), `require(\'./x\')`, and dynamic `import(\'./x\')` in comment-stripped source, resolved NodeNext (.js specifier to .ts file, index.ts for directories).', kind: 'analyzer' },
    { id: 'metrics-import-graph:cycle-detect', name: 'Cycle detection', description: 'Tarjan strongly-connected components (DFS) find every cyclic group, including self-imports; SCCs of size > 1 (or a self-edge) are reported as cycles.', kind: 'detector' },
    { id: 'metrics-import-graph:dfs-report', name: 'DFS report', description: 'Each detected cycle is printed as a closed chain (a -> b -> c -> a) with its member count via the aligned console table.', kind: 'command' },
    { id: 'metrics-import-graph:json-write', name: 'JSON write', description: '.ta/imports.json stores {nodes, edges, cycles, unresolved} — unresolvable relative specifiers are counted instead of crashing the graph build.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(importsCommand);
  },
};

export default m;
