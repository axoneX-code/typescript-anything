import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

interface FingerprintEntry {
  count: number;
  name: string;
  message: string;
  unit: string;
}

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
      // malformed rows carry no fingerprint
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

const m: Module = {
  id: 'record-stack-fingerprint',
  name: 'Stack Fingerprints',
  category: 'record',
  description: 'Hashes stack fingerprints of observed errors into counted sets during recording and flushes a per-fingerprint census (top frames, unique errors, duplication) to .ta/stack-fingerprints.json.',
  keywords: ['stack', 'fingerprint', 'errors', 'dedupe'],
  features: [
    { id: 'record-stack-fingerprint:fingerprint-count', name: 'Fingerprint count', description: 'Counts every observed error fingerprint — live from record:case events and from cases.jsonl error rows including full cause chains.', kind: 'hook' },
    { id: 'record-stack-fingerprint:unique-errors', name: 'Unique errors', description: 'Aggregates unique name+first-message-line signatures so repeated deep errors collapse into one entry.', kind: 'analyzer' },
    { id: 'record-stack-fingerprint:top-frames', name: 'Top frames', description: 'Ranks fingerprints by occurrence with the error name, first message line and unit — the hottest throw sites in the evidence.', kind: 'report' },
    { id: 'record-stack-fingerprint:dedupe-audit', name: 'Dedupe audit', description: 'Reports the total-errors vs unique-fingerprints duplication ratio and flags fingerprints occurring 5+ times as high-duplication error sites.', kind: 'detector' },
  ],
  register(ctx) {
    const live = new Map<string, number>();

    ctx.on('record:case', (payload: unknown) => {
      const row = caseLike(payload);
      if (!row) return;
      const err = row['error'];
      if (!err || typeof err !== 'object') return;
      const fp = (err as Record<string, unknown>)['stackFingerprint'];
      if (typeof fp === 'string') live.set(fp, (live.get(fp) ?? 0) + 1);
    });

    ctx.on('record:after', async () => {
      try {
        const rows = await readCaseRows(casesFile(ctx.config));
        const fingerprints = new Map<string, FingerprintEntry>();
        const signatures = new Map<string, number>();
        let totalErrors = 0;
        for (const row of rows) {
          if (!row['error']) continue;
          totalErrors++;
          let err: unknown = row['error'];
          let depth = 0;
          while (err && typeof err === 'object' && depth < 8) {
            const e = err as Record<string, unknown>;
            const name = String(e['name'] ?? 'Error');
            const message = String(e['message'] ?? '');
            const fp =
              typeof e['stackFingerprint'] === 'string' ? (e['stackFingerprint'] as string) : `${name}/${message.slice(0, 60)}`;
            const cur =
              fingerprints.get(fp) ??
              ({ count: 0, name, message: message.slice(0, 120), unit: String(row['unit'] ?? '') } satisfies FingerprintEntry);
            cur.count++;
            fingerprints.set(fp, cur);
            const signature = `${name}: ${message.split('\n')[0]}`;
            signatures.set(signature, (signatures.get(signature) ?? 0) + 1);
            err = e['cause'];
            depth++;
          }
        }
        // fold live bus counts in (they may exceed the deduped file)
        for (const [fp, count] of live) {
          const cur =
            fingerprints.get(fp) ?? { count: 0, name: 'unknown', message: '', unit: '' };
          cur.count += count;
          totalErrors += count;
          fingerprints.set(fp, cur);
        }
        const ranked = [...fingerprints.entries()].sort((a, b) => b[1].count - a[1].count);
        const unique = fingerprints.size;
        const duplicationRatio = totalErrors ? Number((1 - unique / totalErrors).toFixed(4)) : 0;
        const topFrames = ranked.slice(0, 10).map(([fp, v]) => ({
          fingerprint: fp,
          count: v.count,
          name: v.name,
          firstLine: v.message.split('\n')[0] ?? '',
          unit: v.unit,
        }));
        const uniqueErrors = [...signatures.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([signature, count]) => ({ signature, count }));
        const highDuplication = ranked
          .filter(([, v]) => v.count >= 5)
          .slice(0, 20)
          .map(([fp, v]) => ({ fingerprint: fp, count: v.count, unit: v.unit }));
        const report = {
          generatedAt: new Date().toISOString(),
          totalErrors,
          uniqueFingerprints: unique,
          duplicationRatio,
          topFrames,
          uniqueErrors,
          highDuplication,
        };
        const file = path.join(ctx.config.artifactsDir, 'stack-fingerprints.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        ctx.log.info(`stack-fingerprints: ${totalErrors} errors -> ${unique} unique fingerprints -> ${path.basename(file)}`);
      } catch (err) {
        ctx.log.warn(`record-stack-fingerprint failed: ${String(err)}`);
      }
    });
  },
};

export default m;
