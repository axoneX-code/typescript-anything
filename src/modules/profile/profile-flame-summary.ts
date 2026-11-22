import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-flame-summary — a report section summarizing the profile as top
 * frames (with source links) plus a hand-built SVG icicle chart: rect width
 * is subtree time share, depth is call depth, and below-threshold subtrees
 * are pruned with a visible cutoff note.
 */

type Fn = { key: string; name: string; url: string; line: number; selfMs: number; selfPct: number };
type Edge = { caller: string; callee: string; selfMs: number };
type ProfArt = { totalMs?: number; functions?: Fn[]; edges?: Edge[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const ROOT = '(root)';
const r2 = (v: number): number => Math.round(v * 100) / 100;
const r1 = (v: number): number => Math.round(v * 10) / 10;
const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const xmlEsc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function readArt(rctx: ReportContext): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'profile-cpuprof.json'), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

/** Markdown link for a frame: name -> repo-relative url#Lline when the url maps into the project. */
function linkFor(f: Fn, projectRoot: string): string {
  let url = f.url;
  if (url.startsWith('file://')) url = decodeURIComponent(url.replace(/^file:\/\//, ''));
  if (url === '' || url === '(no file)') return `\`${f.name}\``;
  const abs = path.isAbsolute(url) ? url : path.join(projectRoot, url);
  const rel = path.relative(projectRoot, abs).replace(/\\/g, '/');
  if (rel.startsWith('..')) return `\`${f.name}\``;
  return `[${f.name}](${rel}${f.line > 0 ? `#L${f.line}` : ''})`;
}

/** Icicle: x offset grows left-to-right; width = subtree share; depth = call depth. */
function icicle(root: { name: string; selfMs: number; totalMs: number; children: unknown[] }, grandTotal: number): { svg: string; rects: number; pruned: number } {
  const W = 960;
  const ROW = 16;
  const H = 10 * ROW + 8;
  let rects = 0;
  let pruned = 0;
  const parts: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="monospace" role="img">`];
  const place = (n: { name: string; selfMs: number; totalMs: number; children: unknown[] }, x: number, depth: number): void => {
    if (rects >= 200 || depth > 8) return;
    const w = (n.totalMs / Math.max(grandTotal, 0.001)) * W;
    if (w < 4) {
      pruned += 1;
      return;
    }
    rects += 1;
    const hue = 12 + depth * 26;
    const light = Math.max(30, 66 - depth * 4);
    parts.push(`<rect x="${r1(x)}" y="${depth * ROW}" width="${r1(w)}" height="${ROW - 1}" rx="1" fill="hsl(${hue} 72% ${light}%)"><title>${xmlEsc(`${n.name} — self ${r2(n.selfMs)}ms total ${r2(n.totalMs)}ms`)}</title></rect>`);
    if (w > 70) parts.push(`<text x="${r1(x) + 3}" y="${depth * ROW + 10}" font-size="9" fill="#111">${xmlEsc(trunc(n.name, Math.floor(w / 6)))}</text>`);
    let cx = x;
    const kids = (n.children as Array<{ name: string; selfMs: number; totalMs: number; children: unknown[] }>).slice().sort((a, b) => b.totalMs - a.totalMs);
    for (const c of kids) {
      if (c.totalMs < 0.005 * grandTotal) {
        pruned += 1;
        continue;
      }
      place(c, cx, depth + 1);
      cx += (c.totalMs / Math.max(grandTotal, 0.001)) * W;
    }
  };
  place(root, 0, 0);
  parts.push('</svg>');
  return { svg: parts.join('\n'), rects, pruned };
}

const flameSection: ReporterSection = {
  id: 'profile-flame-summary',
  title: 'Flame summary',
  order: 625,
  description: 'Top frames with source links plus an SVG icicle chart from .ta/profile-cpuprof.json.',
  render: async (rctx): Promise<string> => {
    const art = await readArt(rctx);
    if (art === null) return '_No profile-cpuprof.json artifact — run `ta prof --file <x.cpuprof>` to draw the flame summary._';
    const fns = Array.isArray(art.functions) ? art.functions : [];
    const edges = Array.isArray(art.edges) ? art.edges : [];
    const totalMs = typeof art.totalMs === 'number' ? art.totalMs : 0;
    if (fns.length === 0 || totalMs <= 0) return '_profile-cpuprof.json carries no attributed samples — the flame chart is empty._';
    const nameOf = new Map<string, Fn>();
    for (const f of fns) if (!nameOf.has(f.key)) nameOf.set(f.key, f);
    const kids = new Map<string, Map<string, number>>();
    for (const e of edges) {
      const km = kids.get(e.caller) ?? new Map<string, number>();
      km.set(e.callee, (km.get(e.callee) ?? 0) + e.selfMs);
      kids.set(e.caller, km);
    }
    const kidsOf = (k: string): Map<string, number> => kids.get(k) ?? new Map<string, number>();
    const memo = new Map<string, number>();
    const total = (k: string, visiting: Set<string> = new Set()): number => {
      const hit = memo.get(k);
      if (hit !== undefined) return hit;
      if (visiting.has(k)) return 0;
      visiting.add(k);
      let t = nameOf.get(k)?.selfMs ?? 0;
      for (const [child, edgeMs] of kidsOf(k)) t += child === k ? edgeMs : total(child, visiting);
      visiting.delete(k);
      memo.set(k, t);
      return t;
    };
    // top frames by subtree total
    const topFrames = fns.map((f) => ({ f, t: total(f.key) })).sort((a, b) => b.t - a.t).slice(0, 10);
    const lines: string[] = [];
    lines.push('### Flame summary');
    lines.push('');
    lines.push(`- total attributed ${r2(totalMs)}ms — top 10 frames by subtree time, links resolve to repo-relative sources`);
    lines.push('');
    lines.push('| # | frame | self ms | subtree ms | share |');
    lines.push('| --- | --- | --- | --- | --- |');
    topFrames.forEach((r, i) => {
      lines.push(`| ${i + 1} | ${linkFor(r.f, rctx.config.root)} | ${r2(r.f.selfMs)} | ${r2(r.t)} | ${Math.round((r.t / totalMs) * 100)}% |`);
    });
    lines.push('');
    // icicle tree: per-position self from the creating edge (like the call tree)
    type TN = { name: string; key: string; selfMs: number; totalMs: number; children: TN[] };
    const construct = (key: string, posSelfMs: number, path: Set<string>): TN => {
      const children: TN[] = [];
      let rec = 0;
      for (const [child, edgeMs] of kidsOf(key)) {
        if (child === key || path.has(child)) {
          rec += edgeMs;
          continue;
        }
        path.add(child);
        children.push(construct(child, edgeMs, path));
        path.delete(child);
      }
      children.sort((a, b) => b.totalMs - a.totalMs);
      return { name: nameOf.get(key)?.name ?? key, key, selfMs: posSelfMs, totalMs: posSelfMs + rec + children.reduce((acc, c) => acc + c.totalMs, 0), children };
    };
    const root = construct(ROOT, 0, new Set<string>([ROOT]));
    const chart = icicle(root, Math.max(root.totalMs, 0.001));
    lines.push(chart.svg);
    lines.push('');
    lines.push(`- icicle: ${chart.rects} frame rects (cap 200), width = subtree share, depth = call depth${chart.pruned > 0 ? ` — ${chart.pruned} subtrees pruned below 0.5%` : ''}`);
    lines.push('');
    lines.push('_Source: .ta/profile-cpuprof.json (produced by `ta prof`)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-flame-summary',
  name: 'Flame Summary',
  category: 'profile',
  description: 'Adds a flame summary to the report: the top frames by subtree time with source links, and a hand-built SVG icicle chart where width encodes subtree time and depth encodes call depth.',
  keywords: ['flame', 'icicle', 'svg', 'profile', 'flamegraph'],
  features: [
    { id: 'profile-flame-summary:top-frames', name: 'Top frames', description: 'Ranks the top 10 frames by cycle-safe subtree total (self plus callee subtrees) with self milliseconds and share of total.', kind: 'report' },
    { id: 'profile-flame-summary:icicle-svg', name: 'SVG icicle', description: 'Renders a 960px SVG icicle: rect width is subtree-time share, rows are call depth with a warm depth-hue palette, and rect titles carry self/total milliseconds.', kind: 'generator' },
    { id: 'profile-flame-summary:prune', name: 'Prune', description: 'Subtrees under 0.5% of total are pruned from the chart and counted in the cutoff note, keeping the SVG under 200 rects.', kind: 'report' },
    { id: 'profile-flame-summary:source-links', name: 'Source links', description: 'Frames with a url and line become markdown links to repo-relative file#Lline anchors; frames outside the project root stay plain code spans.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(flameSection);
  },
};

export default m;
