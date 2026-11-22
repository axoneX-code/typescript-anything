import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-call-tree — a report section rolling the caller->callee edges of
 * .ta/profile-cpuprof.json into a single merged call tree with per-position
 * self time, recursion marks, fanout flags, depth-cap folding, and
 * below-threshold pruning.
 */

type Fn = { key: string; name: string; selfMs: number };
type Edge = { caller: string; callee: string; selfMs: number };
type ProfArt = { totalMs?: number; functions?: Fn[]; edges?: Edge[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ROOT = '(root)';
const r2 = (v: number): number => Math.round(v * 100) / 100;
const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

type TNode = { key: string; name: string; selfMs: number; totalMs: number; recMs: number; children: TNode[] };

async function readArt(rctx: ReportContext): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'profile-cpuprof.json'), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

const DEPTH_CAP = 8;
const PRUNE_SHARE = 0.01;

const callTreeSection: ReporterSection = {
  id: 'profile-call-tree',
  title: 'Call tree rollup',
  order: 630,
  description: 'Merged call tree with fanout, recursion marks, depth-cap folding, and pruning from .ta/profile-cpuprof.json.',
  render: async (rctx): Promise<string> => {
    const art = await readArt(rctx);
    if (art === null) return '_No profile-cpuprof.json artifact — run `ta prof --file <x.cpuprof>` to grow the call tree._';
    const fns = Array.isArray(art.functions) ? art.functions : [];
    const edges = Array.isArray(art.edges) ? art.edges : [];
    if (edges.length === 0) return '_profile-cpuprof.json carries no caller->callee edges — nothing to roll up._';
    const nameOf = new Map<string, string>();
    for (const f of fns) nameOf.set(f.key, f.name);
    const kids = new Map<string, Map<string, number>>();
    for (const e of edges) {
      const km = kids.get(e.caller) ?? new Map<string, number>();
      km.set(e.callee, (km.get(e.callee) ?? 0) + e.selfMs);
      kids.set(e.caller, km);
    }
    const kidsOf = (k: string): Map<string, number> => kids.get(k) ?? new Map<string, number>();
    // construct(): self time is attributed per position (the edge that created it)
    const construct = (key: string, posSelfMs: number, path: Set<string>): TNode => {
      const children: TNode[] = [];
      let recMs = 0;
      for (const [child, edgeMs] of kidsOf(key)) {
        if (child === key || path.has(child)) {
          recMs += edgeMs; // self- and mutual-recursion back-edges roll into recMs
          continue;
        }
        path.add(child);
        children.push(construct(child, edgeMs, path));
        path.delete(child);
      }
      children.sort((a, b) => b.totalMs - a.totalMs);
      const totalMs = posSelfMs + recMs + children.reduce((acc, c) => acc + c.totalMs, 0);
      return { key, name: nameOf.get(key) ?? trunc(key, 40), selfMs: posSelfMs, totalMs, recMs, children };
    };
    const root = construct(ROOT, 0, new Set<string>([ROOT]));
    const grandTotal = root.totalMs > 0 ? root.totalMs : 1;
    const pruneFloor = PRUNE_SHARE * grandTotal;
    let prunedCount = 0;
    let prunedMs = 0;
    let foldedCount = 0;
    let foldedMs = 0;
    let maxFanout = 0;
    const prune = (n: TNode, depth: number): void => {
      maxFanout = Math.max(maxFanout, n.children.length);
      const kept: TNode[] = [];
      for (const c of n.children) {
        if (depth + 1 > DEPTH_CAP) {
          foldedCount += 1 + c.children.length;
          foldedMs += c.totalMs;
        } else if (c.totalMs < pruneFloor) {
          prunedCount += 1;
          prunedMs += c.totalMs;
        } else {
          prune(c, depth + 1);
          kept.push(c);
        }
      }
      n.children = kept;
    };
    prune(root, 0);
    const lines: string[] = [];
    lines.push('### Call tree rollup');
    lines.push('');
    lines.push(`- root total ${r2(root.totalMs)}ms — depth cap ${DEPTH_CAP}, prune floor ${r2(pruneFloor)}ms (${Math.round(PRUNE_SHARE * 100)}%)`);
    lines.push('');
    let rendered = 0;
    const walk = (n: TNode, depth: number): void => {
      if (rendered > 300 || depth > DEPTH_CAP) return;
      rendered += 1;
      const share = Math.round((n.totalMs / grandTotal) * 100);
      const fan = n.children.length > 25 ? ` fanout ${n.children.length}⚠` : n.children.length > 0 ? ` fanout ${n.children.length}` : '';
      const rec = n.recMs > 0 ? ` ↻rec ${r2(n.recMs)}ms` : '';
      lines.push(`${'  '.repeat(depth)}- \`${trunc(n.name, 44)}\` self ${r2(n.selfMs)}ms · total ${r2(n.totalMs)}ms (${share}%)${fan}${rec}`);
      for (const c of n.children) walk(c, depth + 1);
    };
    walk(root, 0);
    lines.push('');
    lines.push(`- max fanout ${maxFanout} (flagged above 25)${foldedCount > 0 ? ` — ${foldedCount} frame(s) folded at depth > ${DEPTH_CAP} (${r2(foldedMs)}ms)` : ''}${prunedCount > 0 ? ` — ${prunedCount} frame(s) pruned below floor (${r2(prunedMs)}ms)` : ''}`);
    if (rendered > 300) lines.push(`- rendered rows capped at 300 of the rollup — tighten the prune floor for a smaller tree`);
    lines.push('');
    lines.push('_Source: .ta/profile-cpuprof.json (produced by `ta prof`)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-call-tree',
  name: 'Call Tree',
  category: 'profile',
  description: 'Rolls profile edges into a single merged call tree for the report: per-position self time, recursion marks, fanout flags, a depth cap, and below-threshold pruning with visible totals.',
  keywords: ['call-tree', 'rollup', 'pruning', 'fanout', 'recursion', 'profile'],
  features: [
    { id: 'profile-call-tree:fanout', name: 'Fanout', description: 'Shows each node call-site fanout (distinct merged children) and flags fanout above 25 with a warning marker; the section footer reports the max fanout.', kind: 'report' },
    { id: 'profile-call-tree:recursion', name: 'Recursion', description: 'Self- and mutual-recursion back-edges are detected during construction and rendered as ↻rec marks with the attributed milliseconds instead of looping the tree.', kind: 'report' },
    { id: 'profile-call-tree:depth-cap', name: 'Depth cap', description: 'Frames below depth 8 are folded into a counted, time-summarized bucket so deep stacks stay readable.', kind: 'report' },
    { id: 'profile-call-tree:prune', name: 'Prune', description: 'Subtrees under 1% of root total are pruned and reported as a count plus the milliseconds they represented; the render itself is capped at 300 rows.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(callTreeSection);
  },
};

export default m;
