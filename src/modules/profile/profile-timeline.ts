import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-timeline — a report section rendering the event timeline of the
 * profiled run: it re-reads the raw .cpuprof files listed in
 * .ta/profile-cpuprof.json, time-buckets each sample stream, draws a unicode
 * bar per bucket, detects abnormally long timeDeltas as gaps, and marks
 * hot-function phase switches.
 */

type ProfNode = { id?: number; callFrame?: { functionName?: string; url?: string; lineNumber?: number } };
type ProfFile = { nodes?: ProfNode[]; samples?: number[]; timeDeltas?: number[] };
type ProfArt = { files?: string[]; totalMs?: number; sampleCount?: number };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const r2 = (v: number): number => Math.round(v * 100) / 100;
const BUCKETS = 40;
const BLOCKS = '·▁▂▃▄▅▆▇█';

function fnKeyOf(n: ProfNode): string {
  const cf = n.callFrame;
  const name = cf?.functionName && cf.functionName.length > 0 ? cf.functionName : '(anonymous)';
  return `${name}@${cf?.url ?? ''}:${cf?.lineNumber ?? 0}`;
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

async function readArt(rctx: ReportContext): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'profile-cpuprof.json'), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

type Timeline = { file: string; totalUs: number; buckets: Map<string, number>[]; gapMs: number; gaps: Array<{ atMs: number; us: number }>; marks: string[] };

function timelineOf(file: string, prof: ProfFile): Timeline | null {
  const deltas = Array.isArray(prof.timeDeltas) ? prof.timeDeltas : [];
  const samples = Array.isArray(prof.samples) ? prof.samples : [];
  if (samples.length === 0 || deltas.length === 0) return null;
  const keyOf = new Map<number, string>();
  for (const n of Array.isArray(prof.nodes) ? prof.nodes : []) if (typeof n?.id === 'number') keyOf.set(n.id, fnKeyOf(n));
  const med = median(deltas.map((d) => Math.max(0, Number(d) || 0)));
  const gapUs = Math.max(10 * med, 50_000);
  let totalUs = 0;
  const events: Array<{ t: number; key: string }> = [];
  for (let i = 0; i < samples.length; i++) {
    const d = Math.max(0, Number(deltas[i]) || 0);
    totalUs += d;
    events.push({ t: totalUs, key: keyOf.get(Number(samples[i])) ?? '(unknown)' });
  }
  const spanUs = Math.max(totalUs, 1);
  const buckets: Map<string, number>[] = Array.from({ length: BUCKETS }, () => new Map<string, number>());
  const gaps: Array<{ atMs: number; us: number }> = [];
  let t = 0;
  for (let i = 0; i < events.length; i++) {
    const d = i === 0 ? 0 : Math.max(0, Number(deltas[i]) || 0);
    t = events[i].t ?? t;
    if (d > gapUs) gaps.push({ atMs: (t - d) / 1000, us: d });
    const idx = Math.min(BUCKETS - 1, Math.floor(((events[i].t ?? 0) / spanUs) * BUCKETS));
    const b = buckets[idx] ?? new Map<string, number>();
    b.set(events[i].key, (b.get(events[i].key) ?? 0) + d);
    buckets[idx] = b;
  }
  const marks: string[] = [];
  let prev: string | null = null;
  buckets.forEach((b, i) => {
    let dom: string | null = null;
    let domUs = -1;
    for (const [k, us] of b) {
      if (us > domUs) {
        dom = k;
        domUs = us;
      }
    }
    if (dom !== null && dom !== prev) {
      if (prev !== null && marks.length < 8) marks.push(`t≈${r2((i / BUCKETS) * (spanUs / 1000))}s ${prev.split('@')[0]} → ${dom.split('@')[0]}`);
      prev = dom;
    }
  });
  return { file, totalUs, buckets, gapMs: gapUs / 1000, gaps, marks };
}

const timelineSection: ReporterSection = {
  id: 'profile-timeline',
  title: 'Event timeline',
  order: 610,
  description: 'Time-bucketed sample timeline with unicode bars, gap detection, and hot-function phase marks from the raw .cpuprof files.',
  render: async (rctx): Promise<string> => {
    const art = await readArt(rctx);
    if (art === null) return '_No profile-cpuprof.json artifact — run `ta prof --file <x.cpuprof>` to draw the event timeline._';
    const files = (Array.isArray(art.files) ? art.files : []).slice(0, 4);
    if (files.length === 0) return '_profile-cpuprof.json lists no source .cpuprof files — re-run `ta prof` to record them._';
    const timelines: Timeline[] = [];
    const skipped: string[] = [];
    for (const f of files) {
      const abs = path.isAbsolute(f) ? f : path.join(rctx.config.root, f);
      try {
        const v: unknown = JSON.parse(await fsp.readFile(abs, 'utf8'));
        const tl = timelineOf(f, isObj(v) ? (v as ProfFile) : {});
        if (tl === null) skipped.push(f);
        else timelines.push(tl);
      } catch {
        skipped.push(f);
      }
    }
    if (timelines.length === 0) {
      return `_No readable sample stream in the recorded .cpuprof files (${skipped.join(', ')}) — the timeline needs samples/timeDeltas._`;
    }
    const lines: string[] = [];
    lines.push('### Event timeline');
    lines.push('');
    for (const tl of timelines) {
      const bucketMs = tl.buckets.map((b) => [...b.values()].reduce((acc, v) => acc + v, 0) / 1000);
      const maxMs = Math.max(...bucketMs, 0.001);
      const bar = bucketMs.map((ms) => BLOCKS[Math.min(BLOCKS.length - 1, Math.ceil((ms / maxMs) * (BLOCKS.length - 1)))]).join('');
      lines.push(`- \`${tl.file}\` — span ${r2(tl.totalUs / 1000)}ms, ${BUCKETS} buckets (bar scaled to hottest bucket ${r2(maxMs)}ms):`);
      lines.push(`  - \`${bar}\``);
      const hot = tl.buckets.map((b, i) => ({ i, dom: [...b.entries()].sort((x, y) => y[1] - x[1])[0] })).filter((h) => h.dom);
      for (const h of hot.slice(0, 3)) lines.push(`  - bucket ${h.i} (${r2(bucketMs[h.i] ?? 0)}ms) — \`${(h.dom as [string, number])[0].split('@')[0]}\``);
      if (tl.gaps.length > 0) {
        const worst = [...tl.gaps].sort((a, b) => b.us - a.us).slice(0, 5);
        lines.push(`  - gaps (delta > ${r2(tl.gapMs)}ms, 10x median): ${worst.map((g) => `${r2(g.us / 1000)}ms @ t=${r2(g.atMs)}s`).join(', ')}`);
      } else {
        lines.push('  - gaps: none — no sample delta exceeded the gap threshold');
      }
      if (tl.marks.length > 0) lines.push(`  - marks (hot-function phase switches): ${tl.marks.join('; ')}`);
    }
    if (skipped.length > 0) lines.push(`- skipped (no sample stream): ${skipped.join(', ')}`);
    lines.push('');
    lines.push('_Source: .ta/profile-cpuprof.json files list (raw .cpuprof re-read per render)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-timeline',
  name: 'Timeline',
  category: 'profile',
  description: 'Renders the profiled run as an event timeline: time-bucketed sample bars per .cpuprof file, long-delta gap detection, and hot-function phase switch marks.',
  keywords: ['timeline', 'buckets', 'gaps', 'profile', 'render'],
  features: [
    { id: 'profile-timeline:buckets', name: 'Time buckets', description: 'Re-reads the raw .cpuprof sample stream and aggregates leaf self microseconds into 40 time buckets, reporting the dominant function of the three hottest buckets.', kind: 'report' },
    { id: 'profile-timeline:gaps', name: 'Gap detection', description: 'Flags sample deltas beyond max(10x the median delta, 50ms) as gaps — long stalls such as GC, disk, or blocking syscalls — with duration and timestamp.', kind: 'report' },
    { id: 'profile-timeline:marks', name: 'Phase marks', description: 'Marks bucket boundaries where the dominant hot function switches, rendering the phase change list (up to 8) for the run.', kind: 'report' },
    { id: 'profile-timeline:render', name: 'Unicode render', description: 'Draws one unicode bar row per file (blocks scaled to the hottest bucket) with per-file span, plus skipped-file notes when a file has no sample stream.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(timelineSection);
  },
};

export default m;
