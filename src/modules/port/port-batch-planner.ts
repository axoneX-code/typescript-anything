import path from 'node:path';
import type { CommandSpec, CliContext, Module, SourceFile } from '../../types.js';
import { nowIso, readJson, walkFiles, writeJson } from '../../util.js';

/**
 * port-batch-planner — the `ta plan` command: reads .ta/analysis.json,
 * lists the JS files by export count, extracts `require(...)` / `import ...
 * from '...'` text edges, and proposes a port order that is leaf-first
 * topological (files importing no other project files first). Writes
 * .ta/port-plan.json.
 */
const REQUIRE_RE = /(?:^|[^\w.$])require\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const IMPORT_FROM_RE = /\bimport\s+[^;'"()\n]*?\bfrom\s*['"]([^'"]+)['"]/g;
const BARE_IMPORT_RE = /(?:^|[^\w.$])import\s*['"]([^'"]+)['"]/g;
const EXPORT_COUNT_RE = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+[A-Za-z_$]/g;

interface PlanFile { file: string; bytes: number; exports: number; imports: string[] }

function specifiersOf(text: string): string[] {
  const specs: string[] = [];
  let m: RegExpExecArray | null;
  for (const re of [REQUIRE_RE, IMPORT_FROM_RE, BARE_IMPORT_RE]) {
    re.lastIndex = 0;
    while ((m = re.exec(text)) !== null) specs.push(m[1] ?? '');
  }
  return specs.filter(Boolean);
}

/** Resolve a relative specifier against the walked file set (js/mjs/cjs + index files). */
function resolveProject(spec: string, fromAbs: string, root: string, absSet: Set<string>): string | null {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null; // external package — not an edge
  const base = spec.startsWith('/') ? path.resolve(root, `.${spec}`) : path.resolve(path.dirname(fromAbs), spec);
  for (const cand of [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, path.join(base, 'index.js'), path.join(base, 'index.mjs')]) {
    if (absSet.has(cand)) return cand;
  }
  return null;
}

const planCommand: CommandSpec = {
  name: 'plan',
  summary: 'Propose a leaf-first port order for the JS files in the project and write .ta/port-plan.json.',
  description:
    'Reads .ta/analysis.json (run `ta analyze` first), lists JS files by export count, derives require/import text edges, orders files leaf-first (Kahn topological), and writes .ta/port-plan.json with the order, edges, and any import cycles.',
  usage: 'ta plan',
  run: async (_args, ctx: CliContext) => {
    const analysisPath = path.join(ctx.config.artifactsDir, 'analysis.json');
    const analysis = await readJson(analysisPath);
    if (!analysis) {
      ctx.log.error(`no ${analysisPath} — run \`ta analyze\` first`);
      return 2;
    }
    const root = ctx.config.entry;
    const all: SourceFile[] = await walkFiles(root);
    const js = all.filter((f) => ['js', 'mjs', 'cjs'].includes(f.ext));
    if (!js.length) {
      ctx.log.error(`no JavaScript files under ${root} — nothing to plan`);
      return 1;
    }
    const absSet = new Set(js.map((f) => path.resolve(root, f.path)));

    const exportHints = new Map<string, number>();
    const topUnits = analysis['topUnits'];
    if (Array.isArray(topUnits)) {
      for (const t of topUnits) {
        if (t && typeof t === 'object' && typeof (t as Record<string, unknown>).file === 'string') {
          const r = t as Record<string, unknown>;
          exportHints.set(String(r['file']), Number(r['exports'] ?? 0) || 0);
        }
      }
    }

    const planFiles: PlanFile[] = [];
    const edges: Array<{ from: string; to: string }> = [];
    const deps = new Map<string, Set<string>>();
    const importers = new Map<string, Set<string>>();
    for (const f of js) {
      const rel = f.path;
      deps.set(rel, new Set());
      const text = f.text ?? '';
      let exports = exportHints.get(rel) ?? 0;
      if (!exportHints.has(rel) && text) {
        EXPORT_COUNT_RE.lastIndex = 0;
        exports = (text.match(EXPORT_COUNT_RE) ?? []).length;
      }
      const imports: string[] = [];
      for (const spec of specifiersOf(text)) {
        const targetAbs = resolveProject(spec, path.resolve(root, rel), root, absSet);
        if (!targetAbs) continue;
        const targetRel = path.relative(root, targetAbs).replaceAll('\\', '/');
        imports.push(targetRel);
        edges.push({ from: rel, to: targetRel });
      }
      deps.set(rel, new Set(imports.filter((t) => t !== rel)));
      planFiles.push({ file: rel, bytes: f.bytes, exports, imports });
      for (const t of deps.get(rel)!) {
        const list = importers.get(t) ?? new Set<string>();
        list.add(rel);
        importers.set(t, list);
      }
    }

    const exportsOf = new Map<string, number>();
    for (const p of planFiles) exportsOf.set(p.file, p.exports);
    const byRank = (a: string, b: string): number =>
      (exportsOf.get(b) ?? 0) - (exportsOf.get(a) ?? 0) || a.localeCompare(b);

    // leaf-first topological order: repeatedly take the highest-ranked file
    // whose project dependencies are all already ordered
    const ordered: string[] = [];
    const done = new Set<string>();
    let remaining = js.map((f) => f.path).sort(byRank);
    while (remaining.length) {
      let progressed = false;
      for (let i = 0; i < remaining.length; i++) {
        const file = remaining[i]!;
        const unresolved = [...(deps.get(file) ?? [])].filter((d) => !done.has(d));
        if (unresolved.length) continue;
        ordered.push(file);
        done.add(file);
        remaining.splice(i, 1);
        progressed = true;
        break;
      }
      if (!progressed) break; // import cycle (or self-reference) — break below
    }
    const cycles = remaining.slice().sort(byRank);
    const order = [...ordered, ...cycles];

    const plan = {
      version: 1,
      generatedAt: nowIso(),
      root,
      jsFiles: planFiles.length,
      leafFirst: true,
      byExports: planFiles.slice().sort((a, b) => b.exports - a.exports || a.file.localeCompare(b.file)).map((p) => ({ file: p.file, exports: p.exports })),
      edges,
      cycles,
      order: order.map((file) => {
        const pf = planFiles.find((p) => p.file === file)!;
        return { file, exports: pf.exports, imports: pf.imports };
      }),
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'port-plan.json'), plan);

    ctx.log.table(order.slice(0, 12).map((file, i) => {
      const pf = planFiles.find((p) => p.file === file)!;
      return { port: String(i + 1), file, exports: String(pf.exports), imports: String(pf.imports.length) };
    }));
    ctx.log.info(
      `port plan written to ${path.join(ctx.config.artifactsDir, 'port-plan.json')} — ` +
      `${order.length} file(s) ordered leaf-first (${cycles.length} in import cycles${cycles.length ? ', broken by export count' : ''})`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'port-batch-planner',
  name: 'Batch Planner',
  category: 'port',
  description:
    'Registers the `ta plan` command: lists JS files by export count from analysis.json, extracts require/import edges, and writes a leaf-first topological port order to .ta/port-plan.json.',
  keywords: ['plan', 'topology', 'batch', 'order', 'port'],
  features: [
    { id: 'port-batch-planner:topo-order', name: 'Topological order', description: 'Files are ordered so dependencies are ported before dependents, with import cycles detected and reported as a cycle list.', kind: 'command' },
    { id: 'port-batch-planner:leaf-first', name: 'Leaf first', description: 'Among ready files the highest export count wins, so leaf files with the biggest public surface are ported first.', kind: 'command' },
    { id: 'port-batch-planner:import-edges', name: 'Import edges', description: 'require(...), import-from, and bare-import specifiers are resolved against the project file set (js/mjs/cjs + index files) to build the edge graph.', kind: 'command' },
    { id: 'port-batch-planner:plan-write', name: 'Plan write', description: 'The order, by-exports ranking, full edge list, and cycles are written to .ta/port-plan.json for review and CI.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(planCommand);
  },
};

export default m;
