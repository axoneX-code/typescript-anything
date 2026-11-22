import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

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
  id: 'record-size-guards',
  name: 'Case Size Guards',
  category: 'record',
  description: 'Audits the encoded size of every recorded case against a byte budget and flushes the oversized list plus top offenders to .ta/oversized.json.',
  keywords: ['size', 'budget', 'oversized', 'bytes'],
  features: [
    { id: 'record-size-guards:size-audit', name: 'Size audit', description: 'Measures the exact UTF-8 byte length of every cases.jsonl line (and live payloads on record:case) after each recording run.', kind: 'hook' },
    { id: 'record-size-guards:budget-guard', name: 'Budget guard', description: 'Compares each case against the per-case budget (TA_CASE_BUDGET env, default 64KB) — larger cases are listed and warned about.', kind: 'policy' },
    { id: 'record-size-guards:oversized-report', name: 'Oversized report', description: 'Writes .ta/oversized.json with budgetBytes, totals, malformed-line count and up to 100 oversized case references.', kind: 'hook' },
    { id: 'record-size-guards:top-offenders', name: 'Top offenders', description: 'Ranks the ten largest cases by encoded bytes regardless of budget so size regressions are visible even when nothing is strictly oversized.', kind: 'report' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    let liveMax = 0;

    ctx.on('record:case', (payload: unknown) => {
      const row = caseLike(payload);
      if (!row) return;
      let len = 0;
      try {
        len = JSON.stringify(row)?.length ?? 0;
      } catch {
        len = 0;
      }
      if (len > liveMax) liveMax = len;
    });

    ctx.on('record:after', async () => {
      try {
        const casesFile = path.join(config.artifactsDir, 'cases.jsonl');
        let text = '';
        try {
          text = await fsp.readFile(casesFile, 'utf8');
        } catch {
          // nothing recorded yet — the audit still reports an empty state
        }
        const budget = Math.max(256, Number(process.env['TA_CASE_BUDGET'] ?? 0) || 65536);
        const oversized: Array<{ id: string; unit: string; bytes: number }> = [];
        const offenders: Array<{ id: string; unit: string; bytes: number }> = [];
        let totalCases = 0;
        let totalBytes = 0;
        let malformed = 0;
        let maxBytes = 0;
        const lines = text.split('\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i] ?? '';
          if (!line.trim()) continue;
          const bytes = Buffer.byteLength(line, 'utf8');
          totalBytes += bytes;
          totalCases++;
          if (bytes > maxBytes) maxBytes = bytes;
          let row: Record<string, unknown> | null = null;
          try {
            row = JSON.parse(line) as Record<string, unknown>;
          } catch {
            malformed++;
          }
          const id = row ? String(row['id'] ?? '') : `line:${i}`;
          const unit = row ? String(row['unit'] ?? '') : '';
          offenders.push({ id, unit, bytes });
          if (bytes > budget) oversized.push({ id, unit, bytes });
        }
        offenders.sort((a, b) => b.bytes - a.bytes);
        const report = {
          generatedAt: new Date().toISOString(),
          budgetBytes: budget,
          liveMaxCaseBytes: liveMax,
          totalCases,
          totalBytes,
          malformedLines: malformed,
          maxCaseBytes: maxBytes,
          oversizedCount: oversized.length,
          oversized: oversized.slice(0, 100),
          topOffenders: offenders.slice(0, 10),
        };
        const file = path.join(config.artifactsDir, 'oversized.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        if (oversized.length) {
          ctx.log.warn(`record-size-guards: ${oversized.length} cases exceed ${budget} bytes (see oversized.json)`);
        }
      } catch (err) {
        ctx.log.warn(`record-size-guards failed: ${String(err)}`);
      }
    });
  },
};

export default m;
