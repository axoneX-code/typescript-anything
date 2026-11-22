import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ModuleContext } from '../../types.js';

/**
 * Severity classification for `ta diff` divergences.
 *
 * A `diff:after` handler reads every flagged case's reason string and
 * classifies it into fatal / warn / info with ordered heuristics:
 *
 * - fatal: type mismatches (`type X vs Y`, array/object kind mismatch),
 *   one-side-threw, error mismatches, missing replay rows, missing keys,
 *   key-count and array-hole mismatches — structural breakage that must be
 *   fixed before any swap-in;
 * - info: normalization-family reasons (normalized, unicode, invisible
 *   zero-width, comment/whitespace stripping, order-insensitive) — cosmetic
 *   tolerance territory;
 * - warn: numeric epsilon, NaN/-0, dates, collection sizes, array lengths,
 *   bigint/symbol/function/regexp value mismatches, and any
 *   rule-gated divergence whose rule id hints at normalization;
 * - unclassified reasons default to warn (the safe middle).
 *
 * The full matrix (pattern → severity), counts, the fatal list, and every
 * classified case are written to .ta/severity.json. The handler never throws
 * into the pipeline.
 */

type Severity = 'fatal' | 'warn' | 'info';

const FATAL_PATTERNS = [
  'type ',
  'kind mismatch',
  'threw',
  'error mismatch',
  'no replay row',
  'missing key',
  'key count',
  'hole mismatch',
];

const INFO_PATTERNS = [
  'normalized',
  'unicode',
  'invisible',
  'zero-width',
  'comment',
  'whitespace',
  'order-insensitive',
  'bidi',
];

const WARN_PATTERNS = [
  'number',
  'releps',
  '-0',
  'nan',
  'typed element',
  'date',
  'set cardinality',
  'set differs',
  'map size',
  'array length',
  'bigint',
  'function',
  'symbol',
  'regexp',
  'string',
  'diff rule',
];

interface ClassifiedCase {
  id: string;
  unit: string;
  status: string;
  path: string;
  reason: string;
  severity: Severity;
}

function classify(status: string, reason: string): Severity {
  const r = reason.toLowerCase();
  if (status === 'error') return 'fatal';
  if (FATAL_PATTERNS.some((p) => r.includes(p))) return 'fatal';
  if (INFO_PATTERNS.some((p) => r.includes(p))) return 'info';
  if (WARN_PATTERNS.some((p) => r.includes(p))) return 'warn';
  return 'warn'; // unclassified defaults to the safe middle
}

const m: Module = {
  id: 'diff-severity-matrix',
  name: 'Severity Matrix',
  category: 'diff',
  description: 'Classifies every divergence reason into fatal/warn/info via reason-string heuristics and writes .ta/severity.json.',
  keywords: ['severity', 'triage', 'classify', 'fatal', 'warn', 'info'],
  features: [
    { id: 'diff-severity-matrix:reason-classify', name: 'Reason classification', description: 'Ordered reason-string heuristics (fatal → info → warn) assign a severity to every flagged case; the pattern matrix is written into the artifact.', kind: 'hook' },
    { id: 'diff-severity-matrix:fatal-type-mismatch', name: 'Fatal type mismatches', description: 'Type mismatches, kind mismatches, one-side-threw, error mismatches, missing keys/rows and hole mismatches are fatal.', kind: 'hook' },
    { id: 'diff-severity-matrix:warn-numeric', name: 'Warn numeric', description: 'Numeric epsilon, relEps, NaN and -0 reasons, dates, collection sizes, array lengths, and unclassified reasons land on warn.', kind: 'hook' },
    { id: 'diff-severity-matrix:info-normalization', name: 'Info normalization', description: 'Normalization-family reasons — normalized, unicode, invisible zero-width, comments, whitespace, order-insensitivity — land on info.', kind: 'hook' },
  ],
  register(ctx: ModuleContext) {
    ctx.on('diff:after', async (payload) => {
      try {
        const report = payload as {
          total?: number;
          divergent?: number;
          errors?: number;
          cases?: Array<{ id: string; unit: string; status: string; path?: string; reason?: string }>;
        };
        if (!report || !Array.isArray(report.cases)) return;
        const rows: ClassifiedCase[] = [];
        for (const c of report.cases) {
          if (!c || c.status === 'equal') continue;
          rows.push({
            id: String(c.id),
            unit: String(c.unit),
            status: String(c.status),
            path: String(c.path ?? ''),
            reason: String(c.reason ?? '').slice(0, 160),
            severity: classify(String(c.status), String(c.reason ?? '')),
          });
        }
        const counts: Record<Severity, number> = { fatal: 0, warn: 0, info: 0 };
        for (const row of rows) counts[row.severity]++;
        const out = {
          generatedAt: new Date().toISOString(),
          matrix: { fatal: FATAL_PATTERNS, info: INFO_PATTERNS, warn: WARN_PATTERNS, default: 'warn' },
          counts,
          totalFlagged: rows.length,
          fatal: rows.filter((r) => r.severity === 'fatal').slice(0, 20),
          all: rows,
        };
        const file = path.join(ctx.config.artifactsDir, 'severity.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(out, null, 2) + '\n', 'utf8');
        ctx.log.table([
          { severity: 'fatal', count: String(counts.fatal) },
          { severity: 'warn', count: String(counts.warn) },
          { severity: 'info', count: String(counts.info) },
        ]);
        if (counts.fatal > 0) {
          ctx.log.error(
            `[diff-severity-matrix] ${counts.fatal} FATAL divergence(s) — type-level mismatches must be fixed before swap-in (see ${file})`,
          );
        } else {
          ctx.log.info(`[diff-severity-matrix] no fatal divergences; ${totalNote(rows.length, counts)} written to ${file}`);
        }
      } catch {
        // a misbehaving classifier must never break the diff pipeline
      }
    });
  },
};

function totalNote(total: number, counts: Record<Severity, number>): string {
  return `severity breakdown of ${total} flagged case(s) (${counts.warn} warn, ${counts.info} info)`;
}

export default m;
