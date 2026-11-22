import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * profile-cpuprof-parse — `ta prof` decodes V8 .cpuprof/.cpuprofile sampling
 * profiles with per-sample self-time attribution, caller->callee edges,
 * multi-file merge, and an optional baseline copy in .ta/.
 */

type ProfNode = {
  id?: number;
  callFrame?: { functionName?: string; url?: string; lineNumber?: number };
  hitCount?: number;
  children?: number[];
};
type ProfFile = { nodes?: ProfNode[]; samples?: number[]; timeDeltas?: number[] };
type FnAgg = { key: string; name: string; url: string; line: number; selfUs: number; hits: number };
type Parsed = { file: string; sampleBased: boolean; sampleCount: number; totalUs: number; funcs: Map<string, FnAgg>; edges: Map<string, number> }; // edges: caller \u0000 callee -> callee self time under that caller

const ROOT = '(root)';
const r2 = (v: number): number => Math.round(v * 100) / 100;

function fnParts(n: ProfNode | undefined): { key: string; name: string; url: string; line: number } {
  const cf = n?.callFrame;
  const name = cf?.functionName && cf.functionName.length > 0 ? cf.functionName : '(anonymous)';
  const url = cf?.url && cf.url.length > 0 ? cf.url : '(no file)';
  const line = cf?.lineNumber ?? 0;
  return { key: `${name}@${url}:${line}`, name, url, line };
}
function parseOne(file: string, prof: ProfFile, fallbackIntervalUs: number): Parsed {
  const nodes = Array.isArray(prof.nodes) ? prof.nodes : [];
  const byId = new Map<number, ProfNode>();
  const parentOf = new Map<number, number>();
  for (const n of nodes) if (typeof n?.id === 'number') byId.set(n.id, n);
  for (const n of nodes) {
    if (typeof n?.id !== 'number') continue;
    for (const c of n.children ?? []) {
      if (typeof c === 'number' && c !== n.id && byId.has(c) && !parentOf.has(c)) parentOf.set(c, n.id);
    }
  }
  // root normalization: children of the profile root (or parentless nodes) get the synthetic (root) caller
  const rootIds = new Set<number>();
  for (const n of nodes) if (typeof n?.id === 'number' && !parentOf.has(n.id)) rootIds.add(n.id);
  const selfUs = new Map<number, number>();
  const hits = new Map<number, number>();
  let totalUs = 0;
  let sampleCount = 0;
  let sampleBased = false;
  const deltas = Array.isArray(prof.timeDeltas) ? prof.timeDeltas : [];
  const samples = Array.isArray(prof.samples) ? prof.samples : [];
  if (samples.length > 0 && deltas.length > 0) {
    sampleBased = true; // self time: charge each sample's delta to its leaf node
    sampleCount = samples.length;
    for (let i = 0; i < samples.length; i++) {
      const d = Math.max(0, Number(deltas[i]) || 0);
      const id = Number(samples[i]);
      selfUs.set(id, (selfUs.get(id) ?? 0) + d);
      hits.set(id, (hits.get(id) ?? 0) + 1);
      totalUs += d;
    }
  } else {
    for (const n of nodes) {
      if (typeof n?.id !== 'number' || typeof n.hitCount !== 'number') continue;
      const h = Math.max(0, Math.floor(n.hitCount));
      if (h > 0) {
        selfUs.set(n.id, h * fallbackIntervalUs);
        hits.set(n.id, h);
        totalUs += h * fallbackIntervalUs;
      }
      sampleCount += n.hitCount;
    }
  }
  const funcs = new Map<string, FnAgg>();
  const edges = new Map<string, number>();
  for (const n of nodes) {
    if (typeof n?.id !== 'number') continue;
    const p = fnParts(n);
    const f = funcs.get(p.key) ?? { key: p.key, name: p.name, url: p.url, line: p.line, selfUs: 0, hits: 0 };
    f.selfUs += selfUs.get(n.id) ?? 0;
    f.hits += hits.get(n.id) ?? 0;
    funcs.set(p.key, f);
    const parentId = parentOf.get(n.id);
    const caller = parentId === undefined || rootIds.has(parentId) ? ROOT : fnParts(byId.get(parentId)).key;
    const us = selfUs.get(n.id) ?? 0;
    if (us > 0) edges.set(`${caller}\u0000${p.key}`, (edges.get(`${caller}\u0000${p.key}`) ?? 0) + us);
  }
  return { file, sampleBased, sampleCount, totalUs, funcs, edges };
}
function mergeAll(list: Parsed[]): Parsed {
  const funcs = new Map<string, FnAgg>();
  const edges = new Map<string, number>();
  let totalUs = 0;
  let sampleCount = 0;
  let sampleBased = false;
  for (const p of list) {
    totalUs += p.totalUs;
    sampleCount += p.sampleCount;
    sampleBased = sampleBased || p.sampleBased;
    for (const f of p.funcs.values()) {
      const agg = funcs.get(f.key) ?? { key: f.key, name: f.name, url: f.url, line: f.line, selfUs: 0, hits: 0 };
      agg.selfUs += f.selfUs;
      agg.hits += f.hits;
      funcs.set(f.key, agg);
    }
    for (const [k, v] of p.edges) edges.set(k, (edges.get(k) ?? 0) + v);
  }
  return { file: '(merged)', sampleBased, sampleCount, totalUs, funcs, edges };
}
const profCommand: CommandSpec = {
  name: 'prof',
  summary: 'Decode V8 .cpuprof/.cpuprofile sampling profiles into .ta/profile-cpuprof.json with self-time attribution and multi-file merge.',
  usage: 'ta prof --file <a.cpuprof>[,<b.cpuprof>] [more.cpuprof ...] [--interval 1000] [--save-baseline]',
  description:
    'samples/timeDeltas self time per leaf node (hitCount x interval as fallback), per-function rollup, caller->callee edges; merge keyed on function@url:line. --save-baseline writes the same document as .ta/profile-baseline.json for the profile baseline diff reporter.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const fileFlag = typeof args.flags.file === 'string' ? args.flags.file : '';
      const files = [...fileFlag.split(',').map((s) => s.trim()).filter(Boolean), ...args.positionals.map(String).filter((s) => s.length > 0)];
      if (files.length === 0) {
        ctx.log.error('prof requires --file <path.cpuprof> (comma list or positional paths)');
        return 2;
      }
      const intervalUs = Math.max(10, Math.floor(Number(args.flags.interval) || 1000));
      const parsed: Parsed[] = [];
      for (const f of files) {
        const abs = path.isAbsolute(f) ? f : path.join(ctx.config.root, f);
        try {
          const json: unknown = JSON.parse(await fsp.readFile(abs, 'utf8'));
          if (typeof json !== 'object' || json === null || !Array.isArray((json as ProfFile).nodes)) {
            throw new Error('no nodes[] — not a V8 sampling profile');
          }
          parsed.push(parseOne(f, json as ProfFile, intervalUs));
        } catch (e) {
          ctx.log.error(`prof: cannot use ${f}: ${e instanceof Error ? e.message : String(e)}`);
          return 1;
        }
      }
      const merged = mergeAll(parsed);
      const fnRows = [...merged.funcs.values()]
        .filter((f) => f.selfUs > 0)
        .sort((a, b) => b.selfUs - a.selfUs)
        .map((f) => ({ key: f.key, name: f.name, url: f.url, line: f.line, selfMs: r2(f.selfUs / 1000), selfPct: merged.totalUs > 0 ? r2((f.selfUs / merged.totalUs) * 100) : 0, hits: f.hits }));
      const edgeRows = [...merged.edges.entries()]
        .filter(([, v]) => v > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([k, v]) => {
          const parts = k.split('\u0000');
          return { caller: parts[0] ?? ROOT, callee: parts[1] ?? ROOT, selfMs: r2(v / 1000) };
        });
      const doc = {
        generatedAt: new Date().toISOString(),
        files,
        totalMs: r2(merged.totalUs / 1000),
        sampleCount: merged.sampleCount,
        intervalUs,
        sampleBased: merged.sampleBased,
        functions: fnRows,
        edges: edgeRows,
      };
      const outPath = path.join(ctx.config.artifactsDir, 'profile-cpuprof.json');
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      if (args.flags['save-baseline'] === true) {
        const baselinePath = path.join(ctx.config.artifactsDir, 'profile-baseline.json');
        await fsp.writeFile(baselinePath, JSON.stringify({ ...doc, role: 'baseline' }, null, 2) + '\n', 'utf8');
        ctx.log.info(`prof: baseline saved to ${baselinePath} (profile baseline diff reporter consumes it)`);
      }
      ctx.log.table(fnRows.slice(0, 12).map((r, i) => ({ rank: i + 1, function: r.name, 'self(ms)': r.selfMs, 'self%': r.selfPct, hits: r.hits })));
      ctx.log.info(
        `prof: ${files.length} file(s) merged — ${merged.sampleCount} samples, ${fnRows.length} functions, ${edgeRows.length} edges, total ${doc.totalMs}ms -> ${outPath}`,
      );
      if (!merged.sampleBased) ctx.log.warn('prof: no samples/timeDeltas in input(s) — self time estimated from hitCount x interval (fallback)');
      return 0;
    } catch (err) {
      ctx.log.error(`prof: internal error: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'profile-cpuprof-parse',
  name: 'CPU Prof Parser',
  category: 'profile',
  description: 'Parses V8 .cpuprof/.cpuprofile sampling profiles with per-sample self-time attribution, caller->callee edges, and multi-profile merge into .ta/profile-cpuprof.json for the profile reporters.',
  keywords: ['cpuprof', 'cpuprofile', 'v8', 'self-time', 'sampling'],
  features: [
    { id: 'profile-cpuprof-parse:nodes', name: 'Node graph', description: 'Builds the id-keyed node graph with parent links from children[] and function@url:line keys, with a synthetic (root) for top-level nodes.', kind: 'utility' },
    { id: 'profile-cpuprof-parse:samples', name: 'Sample stream', description: 'Reads samples[] + timeDeltas[] (negative deltas clamped to zero) and reports the true sample count used for attribution.', kind: 'utility' },
    { id: 'profile-cpuprof-parse:self-time', name: 'Self-time attribution', description: 'Charges each sample microsecond delta to its leaf node, then rolls self time up per function and per caller->callee edge; hitCount x --interval is the fallback when no sample stream exists.', kind: 'utility' },
    { id: 'profile-cpuprof-parse:merge', name: 'Multi-profile merge', description: 'Accepts a comma-separated --file list plus positional paths and merges functions and edges by key so repeated runs accumulate.', kind: 'command' },
    { id: 'profile-cpuprof-parse:baseline-emit', name: 'Baseline emit', description: '--save-baseline writes the identical rollup to .ta/profile-baseline.json (role:baseline) for the profile baseline diff reporter.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(profCommand);
  },
};

export default m;
