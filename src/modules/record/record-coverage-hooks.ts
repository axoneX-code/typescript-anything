import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

function casesFile(config: ResolvedConfig): string {
  return path.join(config.artifactsDir, 'cases.jsonl');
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
      // malformed rows carry no coverage
    }
  }
  return rows;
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

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : Number(((sorted[mid - 1]! + sorted[mid]!) / 2).toFixed(4));
}

const m: Module = {
  id: 'record-coverage-hooks',
  name: 'Coverage Proxy',
  category: 'record',
  description: 'Counts distinct recorded inputs per unit (live on record:case, authoritative on record:after) and writes .ta/coverage-proxy.json, flagging units with thin evidence.',
  keywords: ['coverage', 'diversity', 'distinct', 'evidence'],
  features: [
    { id: 'record-coverage-hooks:distinct-inputs', name: 'Distinct inputs', description: 'Tracks the set of distinct case ids per unit — ids hash unit+input, so distinct ids approximate distinct inputs — both live and from the persisted file.', kind: 'hook' },
    { id: 'record-coverage-hooks:unit-coverage', name: 'Unit coverage', description: 'Writes .ta/coverage-proxy.json mapping every unit to {distinctInputs, total} after each recording run, merging live bus counts with the deduped file.', kind: 'hook' },
    { id: 'record-coverage-hooks:thin-evidence-flag', name: 'Thin evidence flag', description: 'Units with fewer than 3 distinct recorded inputs are flagged thinEvidence and listed in flaggedThinEvidence with a warning.', kind: 'detector' },
    { id: 'record-coverage-hooks:input-diversity', name: 'Input diversity', description: 'Computes distinct/total diversity ratios per unit and aggregates min/median/mean so monotonous recording sessions are visible in one number.', kind: 'report' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    const live = new Map<string, { ids: Set<string>; total: number }>();

    ctx.on('record:case', (payload: unknown) => {
      const row = caseLike(payload);
      if (!row || typeof row['unit'] !== 'string') return;
      const c = live.get(row['unit']) ?? { ids: new Set<string>(), total: 0 };
      c.total++;
      if (typeof row['id'] === 'string') c.ids.add(row['id']);
      live.set(row['unit'], c);
    });

    ctx.on('record:after', async () => {
      try {
        const rows = await readCaseRows(casesFile(config));
        const perUnit = new Map<string, { ids: Set<string>; total: number }>();
        for (const row of rows) {
          const unit = typeof row['unit'] === 'string' ? row['unit'] : '';
          if (!unit) continue;
          const c = perUnit.get(unit) ?? { ids: new Set<string>(), total: 0 };
          c.total++;
          if (typeof row['id'] === 'string') c.ids.add(row['id']);
          perUnit.set(unit, c);
        }
        // live bus events can exceed the deduped file when ids collide mid-run
        for (const [unit, l] of live) {
          const c = perUnit.get(unit) ?? { ids: new Set<string>(), total: 0 };
          if (l.total > c.total) c.total = l.total;
          for (const id of l.ids) c.ids.add(id);
          perUnit.set(unit, c);
        }
        const units: Record<string, { distinctInputs: number; total: number; diversityRatio: number; thinEvidence: boolean }> = {};
        const flagged: string[] = [];
        const ratios: number[] = [];
        let listed = 0;
        for (const [unit, c] of [...perUnit.entries()].sort((a, b) => b[1].ids.size - a[1].ids.size)) {
          if (listed >= 128) break;
          listed++;
          const distinct = c.ids.size;
          const ratio = c.total ? Number((distinct / c.total).toFixed(4)) : 0;
          const thin = distinct < 3;
          units[unit] = { distinctInputs: distinct, total: c.total, diversityRatio: ratio, thinEvidence: thin };
          ratios.push(ratio);
          if (thin) flagged.push(unit);
        }
        const mean = ratios.length
          ? Number((ratios.reduce((a, b) => a + b, 0) / ratios.length).toFixed(4))
          : 0;
        const report = {
          generatedAt: new Date().toISOString(),
          totalCases: rows.length,
          unitCount: perUnit.size,
          units,
          flaggedThinEvidence: flagged,
          inputDiversity: {
            minRatio: ratios.length ? Math.min(...ratios) : 0,
            medianRatio: median(ratios),
            meanRatio: mean,
          },
        };
        const file = path.join(config.artifactsDir, 'coverage-proxy.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        if (flagged.length) {
          ctx.log.warn(
            `record-coverage-hooks: ${flagged.length} units have thin evidence (<3 distinct inputs): ${flagged.slice(0, 5).join(', ')}`,
          );
        }
      } catch (err) {
        ctx.log.warn(`record-coverage-hooks failed: ${String(err)}`);
      }
    });
  },
};

export default m;
