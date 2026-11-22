import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CaseDiff, DiffReport, Module, ModuleContext, ReporterSection } from '../../types.js';

/**
 * kill-shadow-traffic — mirrors every replay:case outcome into a side log
 * (.ta/shadow-mirror.jsonl) that the pipeline never consumes: the mirrored
 * traffic is discarded after a hard cap (safe discard) and exists purely for
 * diagnosis. The report section summarizes mirrored volume per unit, live
 * divergence counts from the diff artifact, the per-op latency delta from the
 * bench artifact, and mirror requests queued by `ta dual`.
 */

const MIRROR_CAP = 2000; // hard cap: older mirrored traffic is discarded
const MIRROR_KEEP = 1000;

interface MirrorRow { ts: string; id: string; unit: string; status: string; }

function mirrorPath(artifactsDir: string): string {
  return path.join(artifactsDir, 'shadow-mirror.jsonl');
}

async function appendMirror(artifactsDir: string, row: MirrorRow): Promise<void> {
  const file = mirrorPath(artifactsDir);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  let prior: string[] = [];
  try {
    const text = await fsp.readFile(file, 'utf8');
    prior = text.split('\n').filter((l) => l.trim() !== '');
  } catch {
    prior = [];
  }
  if (prior.length >= MIRROR_CAP) prior = prior.slice(prior.length - MIRROR_KEEP); // safe discard
  await fsp.writeFile(file, [...prior, JSON.stringify(row)].join('\n') + '\n', 'utf8');
}

async function readMirror(artifactsDir: string): Promise<MirrorRow[]> {
  try {
    const text = await fsp.readFile(mirrorPath(artifactsDir), 'utf8');
    const rows: MirrorRow[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        const r = JSON.parse(line) as Partial<MirrorRow>;
        if (typeof r.unit === 'string' && typeof r.status === 'string') {
          rows.push({ ts: typeof r.ts === 'string' ? r.ts : '', id: typeof r.id === 'string' ? r.id : '', unit: r.unit, status: r.status });
        }
      } catch {
        /* skip malformed mirror line */
      }
    }
    return rows;
  } catch {
    return [];
  }
}

async function readJsonQuiet<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function diffByUnit(diff: DiffReport | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!diff || !Array.isArray(diff.cases)) return map;
  for (const c of diff.cases as CaseDiff[]) {
    if (c.status !== 'equal' && typeof c.unit === 'string') map.set(c.unit, (map.get(c.unit) ?? 0) + 1);
  }
  return map;
}

const shadowSection: ReporterSection = {
  id: 'kill-shadow-traffic',
  title: 'Shadow traffic',
  order: 1520,
  description: 'Mirrored replay volume per unit, divergence counts, latency delta between implementations, and pending mirror requests.',
  render: async (rctx): Promise<string> => {
    try {
      const dir = rctx.config.artifactsDir;
      const mirror = await readMirror(dir);
      const perUnit = new Map<string, { n: number; err: number }>();
      for (const r of mirror) {
        const cur = perUnit.get(r.unit) ?? { n: 0, err: 0 };
        cur.n++;
        if (r.status !== 'ok') cur.err++;
        perUnit.set(r.unit, cur);
      }
      const diff = rctx.artifacts.diff;
      const divergentByUnit = diffByUnit(diff);
      const bench = await readJsonQuiet<{ original?: { perOpMs?: number }; ported?: { perOpMs?: number } }>(path.join(dir, 'bench.json'));
      const dualQueue = await readJsonQuiet<{ requests?: Array<{ unit?: string }> }>(path.join(dir, 'dual-mirror.json'));
      const pending = Array.isArray(dualQueue?.requests) ? dualQueue.requests.filter((r) => r && typeof r.unit === 'string').length : 0;

      const lines: string[] = ['### Shadow traffic', ''];
      lines.push(`- mirrored replay events: **${mirror.length}** (safe discard: log is capped at ${MIRROR_CAP} rows and never feeds the gate)`);
      const a = typeof bench?.original?.perOpMs === 'number' ? bench.original.perOpMs : null;
      const b = typeof bench?.ported?.perOpMs === 'number' ? bench.ported.perOpMs : null;
      if (a !== null && b !== null) {
        const delta = a - b;
        lines.push(`- latency delta: ${(delta * 1000).toFixed(2)}µs/op ${delta >= 0 ? 'faster' : 'slower'} ported (original ${a.toFixed(3)}ms/op vs ported ${b.toFixed(3)}ms/op, from .ta/bench.json)`);
      } else {
        lines.push('- latency delta: n/a — run `ta bench` to record per-op timings for both implementations');
      }
      lines.push(`- divergence count: ${diff ? `${diff.divergent}/${diff.total} cases` : 'n/a — run `ta diff`'}${pending > 0 ? `; pending mirror requests from \`ta dual\`: ${pending}` : ''}`);
      lines.push('');
      lines.push('| unit | mirrored | mirror errors | divergent |');
      lines.push('| --- | --- | --- | --- |');
      const units = [...new Set([...perUnit.keys(), ...divergentByUnit.keys()])].sort();
      for (const unit of units.slice(0, 15)) {
        const s = perUnit.get(unit);
        lines.push(`| ${unit} | ${s?.n ?? 0} | ${s?.err ?? 0} | ${divergentByUnit.get(unit) ?? 0} |`);
      }
      if (units.length === 0) lines.push('| (nothing mirrored yet) | 0 | 0 | 0 |');
      lines.push('');
      lines.push('_Source: .ta/shadow-mirror.jsonl (replay:case mirror), .ta/diff.json, .ta/bench.json, .ta/dual-mirror.json._');
      return lines.join('\n');
    } catch (err) {
      return `_Shadow traffic section failed: ${err instanceof Error ? err.message : String(err)}_`;
    }
  },
};

const m: Module = {
  id: 'kill-shadow-traffic',
  name: 'Shadow Traffic',
  category: 'kill',
  description: 'Mirrors every replay:case outcome into a capped side log (never consumed by the gate) and reports mirrored volume per unit, divergence counts, and the per-op latency delta between the original and ported implementations.',
  keywords: ['shadow', 'mirror', 'traffic', 'latency', 'diff', 'kill'],
  features: [
    { id: 'kill-shadow-traffic:mirror-log', name: 'Mirror log', description: 'Every replay:case event is mirrored into .ta/shadow-mirror.jsonl with ts, case id, unit, and outcome — a throwaway copy of the live traffic.', kind: 'hook' },
    { id: 'kill-shadow-traffic:diff-count', name: 'Diff count', description: 'The section counts non-equal cases per unit from the diff artifact and lists them next to the mirrored volume, so shadowed units line up with their divergence.', kind: 'report' },
    { id: 'kill-shadow-traffic:latency-delta', name: 'Latency delta', description: 'Computes the per-op latency delta between the original and ported implementations from .ta/bench.json, with an explicit n/a note when bench evidence is missing.', kind: 'report' },
    { id: 'kill-shadow-traffic:safe-discard', name: 'Safe discard', description: 'The mirror log is hard-capped at 2000 rows (rotated down to the newest 1000) and is never read by the gate, checks, or exit decisions — pure diagnostics.', kind: 'policy' },
  ],
  register(ctx: ModuleContext) {
    try {
      ctx.on('replay:case', async (payload: unknown) => {
        try {
          const p = payload as { id?: unknown; unit?: unknown; status?: unknown };
          if (typeof p.unit !== 'string' || typeof p.status !== 'string') return;
          await appendMirror(ctx.config.artifactsDir, { ts: new Date().toISOString(), id: typeof p.id === 'string' ? p.id : '', unit: p.unit, status: p.status });
        } catch (err) {
          ctx.log.warn(`kill-shadow-traffic mirror failed: ${String(err)}`);
        }
      });
      ctx.registerReporter(shadowSection);
    } catch (err) {
      ctx.log.warn(`kill-shadow-traffic registration failed: ${String(err)}`);
    }
  },
};

export default m;
