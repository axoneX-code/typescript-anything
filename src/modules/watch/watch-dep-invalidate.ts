import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * watch-dep-invalidate — builds a source import graph (relative imports
 * only), keeps the reverse edges (dependents), and on watch:change
 * computes the transitive invalidation closure with a hard budget. A
 * reporter section renders graph shape, hottest dependents and the last
 * batch so operators can see what a single edit invalidated.
 */

const MAX_FILES = 2000;
const BUDGET = 512;
const SOURCE_EXT = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/;
const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;

interface Graph {
  files: string[];
  edges: Array<{ from: string; to: string }>;
  dependents: Map<string, string[]>;
}

async function walkSources(root: string): Promise<string[]> {
  const out: string[] = [];
  const queue: string[] = [root];
  while (queue.length > 0 && out.length < MAX_FILES) {
    const dir = queue.shift()!;
    let dirents;
    try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (out.length >= MAX_FILES) break;
      if (d.isDirectory()) {
        if (d.name === 'node_modules' || d.name === '.git' || d.name === 'dist' || d.name === '.ta') continue;
        queue.push(path.join(dir, d.name));
      } else if (SOURCE_EXT.test(d.name)) {
        out.push(path.relative(root, path.join(dir, d.name)).replaceAll('\\', '/'));
      }
    }
  }
  return out;
}

async function buildGraph(root: string): Promise<Graph> {
  const files = await walkSources(root);
  const byDir = new Map(files.map((f) => [f, path.posix.dirname(f)] as const));
  const edges: Array<{ from: string; to: string }> = [];
  const dependents = new Map<string, string[]>();
  const fileSet = new Set(files);
  for (const f of files) {
    let text: string;
    try { text = await fsp.readFile(path.join(root, f), 'utf8'); } catch { continue; }
    let spec: RegExpExecArray | null;
    IMPORT_RE.lastIndex = 0;
    while ((spec = IMPORT_RE.exec(text)) !== null) {
      const raw = spec[1] ?? spec[2] ?? spec[3];
      if (raw === undefined || !raw.startsWith('.')) continue; // relative specifiers only
      const dir = byDir.get(f) ?? '';
      const base = path.posix.normalize(path.posix.join(dir, raw)).replace(/^\.\//, '');
      // TS convention: a './x.js' specifier may point at x.ts — try both stems.
      const stems = [base];
      if (/\.(?:js|mjs|cjs)$/.test(base)) stems.push(base.replace(/\.(?:js|mjs|cjs)$/, ''));
      const candidates = stems.flatMap((stem) => [stem, `${stem}.ts`, `${stem}.tsx`, `${stem}.js`, `${stem}.mts`, `${stem}.cts`, `${stem}/index.ts`, `${stem}/index.js`]);
      const target = candidates.find((c) => fileSet.has(c));
      if (target === undefined) continue;
      edges.push({ from: f, to: target });
      const list = dependents.get(target) ?? [];
      list.push(f);
      dependents.set(target, list);
    }
  }
  return { files, edges, dependents };
}

/** Transitive closure of dependents (what must be re-verified when `changed` changes), capped by BUDGET. */
function invalidationClosure(graph: Graph, changed: readonly string[]): { batch: string[]; capped: boolean } {
  const seen = new Set<string>();
  const queue: string[] = [];
  for (const c of changed) {
    const norm = c.replaceAll('\\', '/').replace(/^\.\//, '');
    if (!seen.has(norm)) { seen.add(norm); queue.push(norm); }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const dep of graph.dependents.get(cur) ?? []) {
      if (seen.has(dep)) continue;
      if (seen.size >= BUDGET) return { batch: [...seen], capped: true };
      seen.add(dep);
      queue.push(dep);
    }
  }
  return { batch: [...seen], capped: false };
}

function hottest(graph: Graph, n: number): Array<{ file: string; dependents: number }> {
  return [...graph.dependents.entries()]
    .map(([file, list]) => ({ file, dependents: list.length }))
    .sort((a, b) => b.dependents - a.dependents)
    .slice(0, n);
}

interface GraphHost {
  config: { entry: string };
  store?: { get<T>(key: string): T | undefined; set<T>(key: string, value: T): void };
}

function ensureGraph(host: GraphHost): Promise<Graph> {
  const cached = host.store?.get<Graph>('watch-dep-invalidate:graph');
  if (cached !== undefined) return Promise.resolve(cached);
  return buildGraph(host.config.entry).then((g) => { host.store?.set('watch-dep-invalidate:graph', g); return g; });
}

interface LastBatchRecord { changed?: string[]; invalidated?: number; capped?: boolean; batch?: string[] }

const depSection: ReporterSection = {
  id: 'watch-dep-invalidate',
  title: 'Dependency invalidation graph',
  order: 620,
  description: 'Import graph shape, reverse-edge hottest files, and the last watch invalidation batch against the budget.',
  render: async (rctx: ReportContext): Promise<string> => {
    let graph: Graph;
    try { graph = await ensureGraph(rctx); } catch { return '_Dep-invalidate: import graph could not be built for this run._'; }
    const lines: string[] = ['### Dependency invalidation graph', ''];
    lines.push(`- import graph: ${graph.files.length} source files, ${graph.edges.length} relative import edges (cap ${MAX_FILES} files)`);
    const hot = hottest(graph, 5);
    if (hot.length > 0) {
      lines.push('| most depended-on file | dependents |');
      lines.push('| --- | --- |');
      for (const h of hot) lines.push(`| ${h.file} | ${h.dependents} |`);
      lines.push('');
    } else {
      lines.push('- no relative import edges found — every change is a leaf');
    }
    let lastBatch: LastBatchRecord | null = null;
    try {
      lastBatch = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'dep-invalidate.json'), 'utf8')) as LastBatchRecord;
    } catch { /* no invalidation run yet */ }
    if (lastBatch && typeof lastBatch.invalidated === 'number') {
      const changed = lastBatch.changed ?? [];
      lines.push(`- last invalidation: ${changed.length} changed file(s) → ${lastBatch.invalidated} invalidated${lastBatch.capped === true ? ' (budget capped)' : ''}`);
      const sample = (lastBatch.batch ?? []).slice(0, 8);
      for (const b of sample) lines.push(`  - \`${b}\``);
      if ((lastBatch.batch ?? []).length > sample.length) lines.push(`  - … ${(lastBatch.batch ?? []).length - sample.length} more`);
    } else {
      lines.push(`- no invalidation run yet — \`ta watch\` will write the first batch here (budget ${BUDGET} files)`);
    }
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'watch-dep-invalidate',
  name: 'Dependency Invalidator',
  category: 'watch',
  description: 'Builds the relative-import graph, maintains reverse dependent edges, and on watch:change computes the transitive invalidation batch under a hard budget, rendered in the report.',
  keywords: ['watch', 'dependencies', 'invalidation', 'graph', 'dependents'],
  features: [
    { id: 'watch-dep-invalidate:import-graph', name: 'Import graph', description: 'Scans up to 2000 source files for import/export/require specifiers and resolves relative ones (with .ts/.tsx/.js/index candidates) into real edges.', kind: 'analyzer' },
    { id: 'watch-dep-invalidate:reverse-edges', name: 'Reverse edges', description: 'Stores dependents (who imports me) per file so the reporter can rank the most depended-on sources.', kind: 'analyzer' },
    { id: 'watch-dep-invalidate:batch-closure', name: 'Batch closure', description: 'On watch:change the handler computes the transitive dependents of the changed set, stores it, and persists .ta/dep-invalidate.json for the next run.', kind: 'hook' },
    { id: 'watch-dep-invalidate:budget', name: 'Budget cap', description: 'The closure is hard-capped at 512 files; overflow is reported instead of silently truncating.', kind: 'policy' },
  ],
  register(ctx) {
    try { ctx.registerReporter(depSection); } catch (err) { ctx.log.warn(`watch-dep-invalidate: reporter registration failed: ${String(err)}`); }
    try {
      ctx.on('watch:change', async (payload) => {
        try {
          const p = (payload ?? {}) as { files?: unknown };
          const changed = Array.isArray(p.files) ? p.files.map(String) : [];
          if (changed.length === 0) return;
          const graph = await ensureGraph(ctx);
          const { batch, capped } = invalidationClosure(graph, changed);
          ctx.store.set('watch-dep-invalidate:last-batch', { changed, batch, capped, ts: Date.now() });
          const outFile = path.join(ctx.config.artifactsDir, 'dep-invalidate.json');
          await fsp.mkdir(path.dirname(outFile), { recursive: true });
          await fsp.writeFile(outFile, JSON.stringify({ changed, invalidated: batch.length, capped, batch: batch.slice(0, BUDGET) }, null, 2) + '\n', 'utf8');
          if (capped) ctx.log.warn(`watch-dep-invalidate: budget hit — closure capped at ${BUDGET} files`);
        } catch { /* best-effort invalidation must never break the watch loop */ }
      });
    } catch (err) { ctx.log.warn(`watch-dep-invalidate: event subscription failed: ${String(err)}`); }
  },
};

export { buildGraph, invalidationClosure };
export default m;
