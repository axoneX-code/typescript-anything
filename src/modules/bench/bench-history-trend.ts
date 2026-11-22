import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { writeJson, nowIso } from '../../util.js';

type HistoryEntry = { ts: string; speedup: number | null; perOpA: number; perOpB: number };
type BenchReport = {
  generatedAt?: string;
  original?: { perOpMs?: unknown };
  ported?: { perOpMs?: unknown };
  speedup?: unknown;
};

async function readHistory(file: string): Promise<HistoryEntry[]> {
  try {
    const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryEntry[]) : [];
  } catch {
    return [];
  }
}

function trendOf(prev: HistoryEntry | undefined, cur: HistoryEntry): string {
  if (!prev || typeof prev.speedup !== 'number' || typeof cur.speedup !== 'number') {
    return '· baseline';
  }
  const ratio = prev.speedup > 0 ? cur.speedup / prev.speedup : 1;
  if (ratio > 1.02) return `↑ +${((ratio - 1) * 100).toFixed(1)}% improvement`;
  if (ratio < 0.98) return `↓ ${((ratio - 1) * 100).toFixed(1)}% regression`;
  return '→ steady';
}

const benchHistoryCommand: CommandSpec = {
  name: 'bench-history',
  summary: 'Prints the benchmark history trend (speedup per run) with arrows marking improvements and regressions.',
  usage: 'ta bench-history',
  run: async (_args, ctx: CliContext) => {
    const file = path.join(ctx.config.artifactsDir, 'bench-history.json');
    const arr = await readHistory(file);
    if (!arr.length) {
      ctx.log.warn('no bench-history.json entries — history is appended automatically on every `ta bench` run');
      return 2;
    }
    const rows = arr.map((e, i) => {
      const prev = i > 0 ? arr[i - 1] : undefined;
      return {
        run: i + 1,
        ts: e.ts,
        speedup: typeof e.speedup === 'number' ? `${e.speedup.toFixed(2)}x` : 'n/a',
        'perOpA(us)': Math.round((e.perOpA ?? 0) * 1000 * 100) / 100,
        'perOpB(us)': Math.round((e.perOpB ?? 0) * 1000 * 100) / 100,
        trend: trendOf(prev, e),
      };
    });
    ctx.log.table(rows);
    const regressions = rows.filter((r) => r.trend.startsWith('↓')).length;
    const improvements = rows.filter((r) => r.trend.startsWith('↑')).length;
    ctx.log.info(`${arr.length} runs tracked — ${improvements} improvement(s), ${regressions} regression(s)`);
    const last = rows[rows.length - 1];
    if (last && last.trend.startsWith('↓')) {
      ctx.log.warn(`latest run is a regression vs the previous run (${last.speedup}) — investigate before swapping in`);
      return 1;
    }
    return 0;
  },
};

const m: Module = {
  id: 'bench-history-trend',
  name: 'Bench History Trend',
  category: 'bench',
  description: 'Appends every bench run to a history file and prints the speedup trend with arrows flagging improvements and regressions.',
  keywords: ['bench', 'history', 'trend', 'regression', 'timeseries'],
  features: [
    { id: 'bench-history-trend:history-append', name: 'History append', description: 'A bench:after handler appends {ts, speedup, perOpA, perOpB} to .ta/bench-history.json (capped at 500 entries).', kind: 'hook' },
    { id: 'bench-history-trend:trend-arrows', name: 'Trend arrows', description: 'Each run is compared to its predecessor: ↑ improvement (>+2%), ↓ regression (<-2%), → steady otherwise.', kind: 'utility' },
    { id: 'bench-history-trend:regression-detect', name: 'Regression detection', description: 'Counts regressing runs and exits non-zero when the latest run regressed, for CI tripwires.', kind: 'detector' },
    { id: 'bench-history-trend:history-print', name: 'History printing', description: 'The bench-history command renders the full per-run table with timestamps, speedups, and per-op microseconds.', kind: 'command' },
  ],
  register(ctx) {
    ctx.on('bench:after', (payload) => {
      void (async () => {
        try {
          const p = payload as BenchReport | null;
          const perA = p?.original?.perOpMs as unknown;
          const perB = p?.ported?.perOpMs as unknown;
          if (typeof perA !== 'number' || typeof perB !== 'number') {
            ctx.log.warn('bench-history: bench:after payload missing per-op times — append skipped');
            return;
          }
          const file = path.join(ctx.config.artifactsDir, 'bench-history.json');
          const arr = await readHistory(file);
          arr.push({
            ts: typeof p?.generatedAt === 'string' ? p.generatedAt : nowIso(),
            speedup: typeof p?.speedup === 'number' ? p.speedup : null,
            perOpA: perA,
            perOpB: perB,
          });
          if (arr.length > 500) arr.splice(0, arr.length - 500);
          await writeJson(file, arr);
          ctx.log.info(`bench-history: appended entry #${arr.length} (speedup ${typeof p?.speedup === 'number' ? p.speedup.toFixed(2) + 'x' : 'n/a'})`);
        } catch (err) {
          ctx.log.warn(`bench-history: append failed: ${String(err)}`);
        }
      })();
    });
    ctx.registerCommand(benchHistoryCommand);
  },
};

export default m;
