import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-baseline-diff — a report section diffing .ta/profile-cpuprof.json
 * against .ta/profile-baseline.json (written by `ta prof --save-baseline`):
 * per-function self-time deltas, newly-hot functions, resolved functions, and
 * a noise floor that separates real movement from sample jitter.
 */

type Fn = { key: string; name: string; selfMs: number; selfPct: number };
type ProfArt = { generatedAt?: string; totalMs?: number; intervalUs?: number; functions?: Fn[] };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const r2 = (v: number): number => Math.round(v * 100) / 100;
const trunc = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function readProfile(rctx: ReportContext, name: 'profile-cpuprof.json' | 'profile-baseline.json'): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, name), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

function selfMap(art: ProfArt): Map<string, Fn> {
  const m = new Map<string, Fn>();
  for (const f of Array.isArray(art.functions) ? art.functions : []) m.set(f.key, f);
  return m;
}

const baselineSection: ReporterSection = {
  id: 'profile-baseline-diff',
  title: 'Profile baseline diff',
  order: 650,
  description: 'Self-time delta, new hot functions, resolved functions, and noise classification between the current profile and the saved baseline.',
  render: async (rctx): Promise<string> => {
    const cur = await readProfile(rctx, 'profile-cpuprof.json');
    if (cur === null) return '_No .ta/profile-cpuprof.json — run `ta prof` before asking for a baseline diff._';
    const base = await readProfile(rctx, 'profile-baseline.json');
    if (base === null) return '_No .ta/profile-baseline.json — run `ta prof --file <x.cpuprof> --save-baseline` to pin the reference profile._';
    const curMap = selfMap(cur);
    const baseMap = selfMap(base);
    const curTotal = typeof cur.totalMs === 'number' ? cur.totalMs : 0;
    const baseTotal = typeof base.totalMs === 'number' ? base.totalMs : 0;
    if (curMap.size === 0 || baseMap.size === 0 || curTotal <= 0 || baseTotal <= 0) {
      return '_Baseline or current profile carries no attributed samples — diff skipped._';
    }
    const intervalUs = typeof cur.intervalUs === 'number' ? cur.intervalUs : 1000;
    // noise floor: 1% of total, two sampling intervals, or 0.5ms — whichever is largest
    const noiseMs = Math.max(0.01 * curTotal, (2 * intervalUs) / 1000, 0.5);
    const movers: Array<{ key: string; name: string; delta: number; baseMs: number; curMs: number }> = [];
    let noiseCount = 0;
    for (const [key, f] of curMap) {
      const b = baseMap.get(key);
      const delta = b === undefined ? f.selfMs : f.selfMs - b.selfMs;
      if (Math.abs(delta) <= noiseMs) {
        noiseCount += 1;
        continue;
      }
      movers.push({ key, name: f.name, delta, baseMs: b?.selfMs ?? 0, curMs: f.selfMs });
    }
    movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
    const newHot = [...curMap.values()].filter((f) => !baseMap.has(f.key) && f.selfPct >= 3);
    const resolved = [...baseMap.values()].filter((f) => {
      if (f.selfPct < 3) return false;
      const c = curMap.get(f.key);
      return c === undefined || c.selfMs < 0.3 * f.selfMs;
    });
    const lines: string[] = [];
    lines.push('### Profile baseline diff');
    lines.push('');
    lines.push(`- baseline ${r2(baseTotal)}ms vs current ${r2(curTotal)}ms — total delta ${r2(curTotal - baseTotal)}ms; noise floor ±${r2(noiseMs)}ms (1% of total / 2 intervals)`);
    lines.push(`- ${movers.length} real movers, ${noiseCount} functions classified as noise (below the floor)`);
    lines.push('');
    if (movers.length > 0) {
      lines.push('| # | function | baseline ms | current ms | delta |');
      lines.push('| --- | --- | --- | --- | --- |');
      movers.slice(0, 10).forEach((mv, i) => {
        lines.push(`| ${i + 1} | \`${trunc(mv.name, 40)}\` | ${r2(mv.baseMs)} | ${r2(mv.curMs)} | ${mv.delta > 0 ? '+' : ''}${r2(mv.delta)} |`);
      });
      lines.push('');
    }
    if (newHot.length > 0) {
      lines.push(`- **new hot** (>= 3% self, absent in baseline): ${newHot.slice(0, 6).map((f) => `\`${trunc(f.name, 40)}\` ${r2(f.selfPct)}%`).join(', ')}`);
    } else {
      lines.push('- **new hot**: none — every >= 3% function already existed in the baseline');
    }
    if (resolved.length > 0) {
      lines.push(`- **resolved** (baseline >= 3%, now gone or < 30% of baseline self): ${resolved.slice(0, 6).map((f) => `\`${trunc(f.name, 40)}\``).join(', ')}`);
    } else {
      lines.push('- **resolved**: none — no baseline hotspot dropped below 30% of its old self time');
    }
    lines.push('');
    lines.push('_Sources: .ta/profile-cpuprof.json + .ta/profile-baseline.json (baseline pinned with `ta prof --save-baseline`)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-baseline-diff',
  name: 'Profile Baseline Diff',
  category: 'profile',
  description: 'Compares the current CPU profile with the saved baseline in the report: real self-time movers, newly hot functions, resolved hotspots, and a jitter-aware noise floor.',
  keywords: ['baseline', 'diff', 'profile', 'regression', 'perf'],
  features: [
    { id: 'profile-baseline-diff:delta', name: 'Delta movers', description: 'Per-function self-time delta (current minus baseline), sorted by absolute change, with baseline/current columns and a total-time header.', kind: 'report' },
    { id: 'profile-baseline-diff:new-hot', name: 'New hot', description: 'Functions with >= 3% self share in the current profile that did not exist in the baseline — freshly introduced hotspots.', kind: 'report' },
    { id: 'profile-baseline-diff:resolved', name: 'Resolved', description: 'Baseline functions with >= 3% self that disappeared or fell below 30% of their baseline self time in the current profile.', kind: 'report' },
    { id: 'profile-baseline-diff:noise', name: 'Noise floor', description: 'Deltas within max(1% of total, two sampling intervals, 0.5ms) are classified as noise and excluded from the movers table, with the count reported.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(baselineSection);
  },
};

export default m;
