import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

interface UnitCount {
  total: number;
  errors: number;
  live: number;
}

interface RunEntry {
  at: string;
  total: number;
  units: number;
  errors: number;
  errorRatio: number;
  bytes: number;
  avgCaseBytes: number;
  largestCase: { id: string; unit: string; bytes: number } | null;
  liveCaseEvents: number;
  perUnit: Record<string, { total: number; errors: number }>;
}

const HISTORY_LIMIT = 40;

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

async function readCaseRows(file: string): Promise<Array<Record<string, unknown>>> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // malformed lines are skipped; the flush still counts what it can parse
    }
  }
  return rows;
}

async function readStats(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Atomic write: readers never observe a half-written stats file. */
async function writeJsonFile(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

/** Accepts the current bus payload ({ id, unit }) or a richer row payload. */
function caseLike(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['case', 'row']) {
    const inner = p[key];
    if (inner && typeof inner === 'object') return inner as Record<string, unknown>;
  }
  return p;
}

const m: Module = {
  id: 'record-jsonl-append',
  name: 'JSONL Append Stats',
  category: 'record',
  description: 'Tracks per-unit case counts live during recording and flushes an append-safe run history with file size, average case size and error ratio to .ta/record-stats.json.',
  keywords: ['jsonl', 'stats', 'append', 'evidence', 'flush'],
  features: [
    { id: 'record-jsonl-append:per-unit-counts', name: 'Per-unit counts', description: 'Counts every record:case event per unit and merges the live tally with the authoritative cases.jsonl counts at flush time.', kind: 'hook' },
    { id: 'record-jsonl-append:stats-flush', name: 'Stats flush', description: 'On record:after writes .ta/record-stats.json atomically (tmp+rename), preserving an append-safe history of up to 40 runs.', kind: 'hook' },
    { id: 'record-jsonl-append:size-tracking', name: 'Size tracking', description: 'Tracks the cases.jsonl byte size plus average and largest serialized case for every run entry.', kind: 'hook' },
    { id: 'record-jsonl-append:error-ratio', name: 'Error ratio', description: 'Computes the observed-error ratio (errors / total cases) per run, alongside per-unit error counts.', kind: 'hook' },
  ],
  register(ctx) {
    const perUnit = new Map<string, UnitCount>();
    let liveEvents = 0;

    // per-run accounting: reset at record:before so re-records in one process
    // (watch mode) never bleed previous-run counts into the next flush
    ctx.on('record:before', () => {
      liveEvents = 0;
      perUnit.clear();
    });

    ctx.on('record:case', (payload: unknown) => {
      const row = caseLike(payload);
      if (!row || typeof row['unit'] !== 'string') return;
      liveEvents++;
      const c = perUnit.get(row['unit']) ?? { total: 0, errors: 0, live: 0 };
      c.total++;
      c.live++;
      if (row['error']) c.errors++;
      perUnit.set(row['unit'], c);
    });

    ctx.on('record:after', async () => {
      try {
        const casesFile = artifactFile(ctx.config, 'cases.jsonl');
        const rows = await readCaseRows(casesFile);
        const fileStats = new Map<string, UnitCount>();
        for (const row of rows) {
          if (typeof row['unit'] !== 'string') continue;
          const c = fileStats.get(row['unit']) ?? { total: 0, errors: 0, live: 0 };
          c.total++;
          if (row['error']) c.errors++;
          fileStats.set(row['unit'], c);
        }
        // live bus events can exceed the deduped file when ids collide mid-run
        for (const [unit, live] of perUnit) {
          const c = fileStats.get(unit) ?? { total: 0, errors: 0, live: 0 };
          if (live.total > c.total) {
            c.total = live.total;
            c.live = live.live;
            c.errors = Math.max(c.errors, live.errors);
          }
          fileStats.set(unit, c);
        }
        const total = rows.length;
        const errors = rows.reduce((n, r) => (r['error'] ? n + 1 : n), 0);
        let bytes = 0;
        try {
          bytes = (await fsp.stat(casesFile)).size;
        } catch {
          // no file yet — the run entry still records the live counts
        }
        let largest: { id: string; unit: string; bytes: number } | null = null;
        let serialized = 0;
        for (const row of rows) {
          const len = JSON.stringify(row)?.length ?? 0;
          serialized += len;
          if (!largest || len > largest.bytes) {
            largest = { id: String(row['id'] ?? ''), unit: String(row['unit'] ?? ''), bytes: len };
          }
        }
        const perUnitPlain: Record<string, { total: number; errors: number }> = {};
        let listed = 0;
        for (const [unit, c] of [...fileStats.entries()].sort((a, b) => b[1].total - a[1].total)) {
          if (listed >= 64) break;
          perUnitPlain[unit] = { total: c.total, errors: c.errors };
          listed++;
        }
        const entry: RunEntry = {
          at: new Date().toISOString(),
          total,
          units: fileStats.size,
          errors,
          errorRatio: total ? Number((errors / total).toFixed(4)) : 0,
          bytes,
          avgCaseBytes: total ? Math.round(serialized / total) : 0,
          largestCase: largest,
          liveCaseEvents: liveEvents,
          perUnit: perUnitPlain,
        };
        const statsFile = artifactFile(ctx.config, 'record-stats.json');
        const prev = await readStats(statsFile);
        const prevRuns = prev && Array.isArray(prev['runs']) ? (prev['runs'] as unknown[]) : [];
        const runs = prevRuns.slice(-(HISTORY_LIMIT - 1));
        runs.push(entry);
        await writeJsonFile(statsFile, { generatedAt: entry.at, runs, latest: entry });
        ctx.log.info(
          `record-stats: ${total} cases / ${fileStats.size} units / error ratio ${entry.errorRatio} -> ${path.basename(statsFile)}`,
        );
      } catch (err) {
        ctx.log.warn(`record-jsonl-append: stats flush failed: ${String(err)}`);
      }
    });
  },
};

export default m;
