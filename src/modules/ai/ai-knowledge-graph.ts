import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Case, CliContext, CommandSpec, Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * ai-knowledge-graph — `ta graph` builds a unit-level facts graph from
 * recorded cases (unit nodes with tags) and analyze findings (file nodes,
 * mention edges), answers tag queries and impact-reach BFS, and exports
 * Graphviz dot; the same builder renders a `ta report` section.
 */

interface UnitFact { unit: string; cases: number; errors: number; files: Set<string> }
interface LiteFinding { file: string; message: string }
interface GNode { id: string; kind: 'unit' | 'file'; tags: string[]; label: string }
interface GEdge { from: string; to: string }

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readJsonl(file: string): Promise<Array<Record<string, unknown>>> {
  try {
    return (await fsp.readFile(file, 'utf8')).split('\n').map((l) => l.trim()).filter((l) => l !== '')
      .flatMap((l) => { try { const r: unknown = JSON.parse(l); return isPlainObject(r) ? [r] : []; } catch { return []; } });
  } catch { return []; }
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try { const d: unknown = JSON.parse(await fsp.readFile(file, 'utf8')); return isPlainObject(d) ? d : null; } catch { return null; }
}

function unitFacts(rows: Array<Record<string, unknown>>): Map<string, UnitFact> {
  const map = new Map<string, UnitFact>();
  for (const row of rows) {
    if (typeof row['unit'] !== 'string') continue;
    const f = map.get(row['unit']) ?? { unit: row['unit'], cases: 0, errors: 0, files: new Set<string>() };
    f.cases++;
    if (row['error'] !== undefined) f.errors++;
    const meta = row['meta'];
    if (isPlainObject(meta) && typeof meta['file'] === 'string') f.files.add(meta['file']);
    map.set(row['unit'], f);
  }
  return map;
}

function liteFindings(doc: Record<string, unknown> | null): LiteFinding[] {
  const out: LiteFinding[] = [];
  for (const f of doc !== null && Array.isArray(doc['findings']) ? doc['findings'] : []) {
    if (isPlainObject(f) && typeof f['file'] === 'string' && typeof f['message'] === 'string') out.push({ file: f['file'], message: f['message'] });
  }
  return out;
}

function tagsFor(f: UnitFact): string[] {
  const tags: string[] = [];
  if (f.errors > 0) tags.push('error');
  if (f.cases < 3) tags.push('thin');
  if (f.cases >= 10) tags.push('rich');
  if (f.files.size > 0) tags.push(`file:${[...f.files][0]}`);
  return tags;
}

/** Shared builder: unit+file nodes, mention edges, and degree per node id. */
function buildGraph(facts: Map<string, UnitFact>, findings: LiteFinding[]): { nodes: GNode[]; edges: GEdge[]; degree: Map<string, number> } {
  const nodes: GNode[] = [];
  const edges: GEdge[] = [];
  const files = new Set<string>();
  for (const f of facts.values()) {
    nodes.push({ id: `unit:${f.unit}`, kind: 'unit', tags: tagsFor(f), label: `${f.unit} (${f.cases}c)` });
    for (const file of f.files) files.add(file);
  }
  for (const fd of findings) {
    files.add(fd.file);
    for (const f of facts.values()) {
      if (fd.message.includes(f.unit)) edges.push({ from: `file:${fd.file}`, to: `unit:${f.unit}` });
    }
  }
  for (const file of files) nodes.push({ id: `file:${file}`, kind: 'file', tags: [], label: file });
  const degree = new Map<string, number>();
  for (const e of edges) { degree.set(e.from, (degree.get(e.from) ?? 0) + 1); degree.set(e.to, (degree.get(e.to) ?? 0) + 1); }
  return { nodes, edges, degree };
}

/** BFS over undirected edges: every node within `radius` hops of `start`. */
function impactReach(nodes: GNode[], edges: GEdge[], start: string, radius: number): string[] {
  if (!nodes.some((n) => n.id === start)) return [];
  const adj = new Map<string, string[]>();
  for (const e of edges) { adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]); adj.set(e.to, [...(adj.get(e.to) ?? []), e.from]); }
  const seen = new Map<string, number>([[start, 0]]);
  const queue: string[] = [start];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if ((seen.get(cur) ?? 0) >= radius) continue;
    for (const next of adj.get(cur) ?? []) {
      if (!seen.has(next)) { seen.set(next, (seen.get(cur) ?? 0) + 1); queue.push(next); }
    }
  }
  return [...seen.keys()].filter((id) => id !== start);
}

function renderDot(nodes: GNode[], edges: GEdge[]): string {
  const lines = ['digraph typescript_anything {', '  rankdir=LR;'];
  for (const n of nodes) lines.push(`  ${JSON.stringify(n.id)} [label=${JSON.stringify(n.label)}, shape=${n.kind === 'unit' ? 'ellipse' : 'box'}];`);
  for (const e of edges) lines.push(`  ${JSON.stringify(e.from)} -> ${JSON.stringify(e.to)};`);
  return [...lines, '}'].join('\n') + '\n';
}

const graphCommand: CommandSpec = {
  name: 'graph',
  summary: 'Build the unit-level knowledge graph from cases + analysis findings; query tags, impact reach, and export dot.',
  description:
    'Reads .ta/cases.jsonl (unit nodes with tags) and .ta/analysis.json (file nodes, mention edges) into one graph written to .ta/knowledge-graph.json. --tag <t> filters nodes by tag, --impact <unit> BFS-reaches everything within 2 hops, and --dot writes .ta/knowledge-graph.dot.',
  usage: 'ta graph [--tag <tag>] [--impact <unit>] [--dot]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const rows = await readJsonl(path.join(ctx.config.artifactsDir, 'cases.jsonl'));
    const facts = unitFacts(rows);
    if (facts.size === 0) {
      ctx.log.error(`no recorded units under ${ctx.config.artifactsDir} — the graph is built from recorded cases`);
      return 2;
    }
    const { nodes, edges, degree } = buildGraph(facts, liteFindings(await readJson(path.join(ctx.config.artifactsDir, 'analysis.json'))));
    const tagFlag = typeof args.flags.tag === 'string' ? String(args.flags.tag) : null;
    if (tagFlag !== null) {
      const hits = nodes.filter((n) => n.tags.includes(tagFlag));
      ctx.log.table(hits.map((n) => ({ node: n.id, tags: n.tags.join(',') })));
      ctx.log.info(`graph: ${hits.length} node(s) tagged '${tagFlag}'`);
    }
    const impactFlag = typeof args.flags.impact === 'string' ? String(args.flags.impact) : null;
    if (impactFlag !== null) {
      ctx.log.info(`graph: impact reach of '${impactFlag}' (<=2 hops): ${impactReach(nodes, edges, `unit:${impactFlag}`, 2).join(', ') || 'nothing linked'}`);
    }
    if (args.flags.dot === true || args.flags.dot === 'true') {
      const dotFile = path.join(ctx.config.artifactsDir, 'knowledge-graph.dot');
      await fsp.writeFile(dotFile, renderDot(nodes, edges), 'utf8');
      ctx.log.info(`graph: dot export -> ${dotFile}`);
    }
    const doc = {
      generatedAt: new Date().toISOString(),
      nodes,
      edges,
      topDegree: [...degree.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([id, d]) => ({ id, degree: d })),
    };
    const outFile = path.join(ctx.config.artifactsDir, 'knowledge-graph.json');
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    await fsp.writeFile(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    ctx.log.table(doc.topDegree.map((t) => ({ node: t.id, degree: String(t.degree) })));
    ctx.log.info(`graph: ${nodes.length} node(s) / ${edges.length} edge(s) -> ${outFile}`);
    return 0;
  },
};

const graphSection: ReporterSection = {
  id: 'ai-knowledge-graph:section',
  title: 'AI Knowledge Graph',
  order: 6000,
  description: 'Unit/file graph summary: node and edge counts, tag distribution, and top-degree nodes.',
  render(ctx: ReportContext): string {
    const facts = unitFacts((ctx.artifacts.cases ?? []).map((c: Case) => c as unknown as Record<string, unknown>));
    const { nodes, edges, degree } = buildGraph(facts, liteFindings(ctx.artifacts.analysis ?? null));
    if (nodes.length === 0) return '## AI knowledge graph\n\n_No recorded units — run `ta record` to grow the graph._';
    const tagged = nodes.filter((n) => n.kind === 'unit' && n.tags.length > 0);
    const top = [...degree.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, d]) => `${id}(${d})`).join(' ') || 'n/a';
    return [
      `## AI knowledge graph — ${nodes.length} node(s), ${edges.length} edge(s)`,
      `- unit nodes: ${nodes.filter((n) => n.kind === 'unit').length}; file nodes: ${nodes.filter((n) => n.kind === 'file').length}`,
      `- tagged units: ${tagged.length} (${tagged.slice(0, 8).map((n) => `${n.label} [${n.tags.join(',')}]`).join('; ') || 'none'})`,
      `- top degree: ${top}`,
    ].join('\n');
  },
};

const m: Module = {
  id: 'ai-knowledge-graph',
  name: 'Knowledge Graph',
  category: 'ai',
  description:
    'Builds a unit-level facts graph from recorded cases and analysis findings (ta graph), answers tag queries and impact reach, exports Graphviz dot, and renders a summary section in `ta report`.',
  keywords: ['graph', 'knowledge', 'impact', 'dot', 'units', 'reach'],
  features: [
    { id: 'ai-knowledge-graph:nodes-edges', name: 'Nodes and edges', description: 'Unit nodes (with error/thin/rich tags from case counts) and file nodes (from analysis findings) are linked by mention edges into .ta/knowledge-graph.json.', kind: 'command' },
    { id: 'ai-knowledge-graph:tag-query', name: 'Tag query', description: '--tag filters graph nodes by computed tags (error, thin, rich, file:<path>) and prints the matching node table.', kind: 'command' },
    { id: 'ai-knowledge-graph:impact-reach', name: 'Impact reach', description: '--impact <unit> runs a bounded BFS (2 hops) over undirected edges and reports every node reachable from that unit.', kind: 'utility' },
    { id: 'ai-knowledge-graph:dot-export', name: 'Dot export', description: '--dot emits a Graphviz dot document (ellipses for units, boxes for files) to .ta/knowledge-graph.dot.', kind: 'generator' },
    { id: 'ai-knowledge-graph:report-section', name: 'Report section', description: 'The same graph renders as a `ta report` markdown section: node/edge counts, tag distribution, and top-degree nodes.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(graphCommand);
      ctx.registerReporter(graphSection);
    } catch (err) {
      ctx.log.warn(`ai-knowledge-graph: registration failed: ${String(err)}`);
    }
  },
};

export default m;
