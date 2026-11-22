import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-hotspots — a report section ranking hot functions by self time from
 * .ta/profile-cpuprof.json (produced by `ta prof`). It computes subtree
 * totals from the caller->callee edges, walks down pass-through frames to the
 * outermost-loop frame (the fast-anything style "optimize here" target), and
 * flags inline candidates whose per-hit self time is below the sampling
 * resolution.
 */

type Fn = { key: string; name: string; url: string; line: number; selfMs: number; selfPct: number; hits: number };
type Edge = { caller: string; callee: string; selfMs: number };
type ProfArt = { totalMs?: number; intervalUs?: number; sampleCount?: number; functions?: Fn[]; edges?: Edge[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ROOT = '(root)';
const r2 = (v: number): number => Math.round(v * 100) / 100;
const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function readArt(rctx: ReportContext): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'profile-cpuprof.json'), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

/** Subtree-attributed total per function from edges; cycle-safe memoized recursion. */
function rollup(fns: Fn[], edges: Edge[]): {
  self: Map<string, number>; kids: Map<string, Map<string, number>>; kidsOf: (k: string) => Map<string, number>; total: (k: string) => number; depth: (k: string) => number;
} {
  const self = new Map<string, number>();
  for (const f of fns) self.set(f.key, (self.get(f.key) ?? 0) + f.selfMs);
  const kids = new Map<string, Map<string, number>>();
  for (const e of edges) {
    const m = kids.get(e.caller) ?? new Map<string, number>();
    m.set(e.callee, (m.get(e.callee) ?? 0) + e.selfMs);
    kids.set(e.caller, m);
  }
  const memo = new Map<string, number>();
  const kidsOf = (k: string): Map<string, number> => kids.get(k) ?? new Map<string, number>();
  const total = (k: string, visiting: Set<string> = new Set()): number => {
    const hit = memo.get(k);
    if (hit !== undefined) return hit;
    if (visiting.has(k)) return 0; // cycle edge contributes zero on re-entry
    visiting.add(k);
    let t = self.get(k) ?? 0;
    for (const [child, edgeMs] of kidsOf(k)) t += child === k ? edgeMs : total(child, visiting);
    visiting.delete(k);
    memo.set(k, t);
    return t;
  };
  const depths = new Map<string, number>([[ROOT, 0]]);
  const queue: string[] = [ROOT];
  while (queue.length > 0) {
    const cur = queue.shift() as string;
    for (const child of kidsOf(cur).keys()) {
      if (!depths.has(child)) {
        depths.set(child, (depths.get(cur) ?? 0) + 1);
        queue.push(child);
      }
    }
  }
  return { self, kids, kidsOf, total, depth: (k: string) => depths.get(k) ?? -1 };
}

const hotspotsSection: ReporterSection = {
  id: 'profile-hotspots',
  title: 'Profile hotspots',
  order: 620,
  description: 'Self-time ranking with subtree totals, the outermost-loop frame, and inline candidates from .ta/profile-cpuprof.json.',
  render: async (rctx): Promise<string> => {
    const art = await readArt(rctx);
    if (art === null) return '_No profile-cpuprof.json artifact — run `ta prof --file <x.cpuprof>` (or `ta inspect --profile`) to fill the hotspot table._';
    const fns = Array.isArray(art.functions) ? art.functions : [];
    const edges = Array.isArray(art.edges) ? art.edges : [];
    const totalMs = typeof art.totalMs === 'number' ? art.totalMs : 0;
    if (fns.length === 0 || totalMs <= 0) return '_profile-cpuprof.json carries no attributed samples — nothing to rank._';
    const { self, kidsOf, total, depth } = rollup(fns, edges);
    const ranked = [...fns].sort((a, b) => b.selfMs - a.selfMs);
    // outermost loop: descend while a single child dominates and own self is tiny
    const seen = new Set<string>([ROOT]);
    let frame = ROOT;
    let frameTotal = total(ROOT);
    for (;;) {
      const cands = [...kidsOf(frame).keys()].filter((c) => c !== frame && !seen.has(c));
      if (cands.length === 0) break;
      let best = cands[0] as string;
      for (const c of cands) if (total(c) > total(best)) best = c;
      const bestShare = total(best) / Math.max(frameTotal, 0.001);
      const selfShare = (self.get(frame) ?? 0) / Math.max(frameTotal, 0.001);
      if (bestShare >= 0.8 && selfShare < 0.2) {
        seen.add(best);
        frame = best;
        frameTotal = total(best);
      } else break;
    }
    const intervalUs = typeof art.intervalUs === 'number' ? art.intervalUs : 1000;
    const inline = ranked
      .filter((f) => f.hits >= 50 && (f.selfMs / Math.max(f.hits, 1)) * 1000 < intervalUs)
      .slice(0, 8);
    const lines: string[] = [];
    lines.push('### Profile hotspots');
    lines.push('');
    lines.push(`- **total attributed**: ${r2(totalMs)}ms across ${art.sampleCount ?? 0} samples (interval ~${intervalUs}us)`);
    lines.push('');
    lines.push('| # | function | self ms | self % | subtree ms | depth | callers |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    ranked.slice(0, 15).forEach((f, i) => {
      const callers = edges.filter((e) => e.callee === f.key).length;
      lines.push(`| ${i + 1} | \`${trunc(f.name, 40)}\` | ${r2(f.selfMs)} | ${r2(f.selfPct)}% | ${r2(total(f.key))} | ${depth(f.key)} | ${callers} |`);
    });
    lines.push('');
    if (frame !== ROOT && frameTotal >= 0.05 * totalMs) {
      lines.push(`- **outermost-loop**: \`${trunc(frame, 48)}\` — subtree ${r2(frameTotal)}ms (${r2((frameTotal / totalMs) * 100)}% of total), own self ${r2(((self.get(frame) ?? 0) / Math.max(frameTotal, 0.001)) * 100)}%, depth ${depth(frame)} — the frame where a loop fix pays off`);
    } else {
      lines.push('- **outermost-loop**: no dominant outermost loop found (hot time is spread across sibling frames)');
    }
    if (inline.length > 0) {
      const inlineHits = inline.reduce((acc, f) => acc + f.hits, 0);
      lines.push('');
      lines.push(`- **inline candidates** (${inlineHits} hits below sampling resolution — cost is call overhead, not body):`);
      for (const f of inline) lines.push(`  - \`${trunc(f.name, 40)}\` — ${f.hits} hits, self ${r2(f.selfMs)}ms (<${intervalUs}us per hit)`);
    }
    lines.push('');
    lines.push('_Source: .ta/profile-cpuprof.json (produced by `ta prof`)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-hotspots',
  name: 'Hotspot Rank',
  category: 'profile',
  description: 'Ranks hot functions by self time in the report, computes subtree totals from call edges, pinpoints the outermost-loop frame worth optimizing, and flags below-resolution inline candidates.',
  keywords: ['hotspot', 'self-time', 'flame', 'optimization', 'profile'],
  features: [
    { id: 'profile-hotspots:self-sort', name: 'Self-time sort', description: 'Ranks all attributed functions by self milliseconds with self share, subtree total, call depth, and caller count columns.', kind: 'report' },
    { id: 'profile-hotspots:outermost-loop', name: 'Outermost loop', description: 'Descends from (root) through pass-through frames (single child >= 80% of subtree, own self < 20%) to the outermost frame enclosing the hot loop — the fast-anything optimize-here target.', kind: 'report' },
    { id: 'profile-hotspots:inline-cost', name: 'Inline cost', description: 'Flags functions with >= 50 hits whose per-hit self time is below the sampling interval: their cost is call overhead, so they are prime inline candidates.', kind: 'report' },
    { id: 'profile-hotspots:top-n', name: 'Top-N table', description: 'Renders the top 15 rows plus total attributed milliseconds and sample count header, with a missing-artifact note instead of an empty crash.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(hotspotsSection);
  },
};

export default m;
