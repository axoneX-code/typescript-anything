import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * ai-task-envelope — a gate check that validates agent task envelopes
 * (.ta/agent-tasks.jsonl, the artifact written by `ta agents`) against the
 * envelope schema, proves JSON round-trip stability, and detects drift
 * between envelope units and the units that still have recorded cases.
 */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'error', summary, details };
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/** Parse the JSONL envelope artifact into rows (malformed lines counted). */
async function readEnvelopes(file: string): Promise<{ rows: Array<Record<string, unknown>>; badLines: number }> {
  const text = await readText(file);
  if (text === null) return { rows: [], badLines: 0 };
  const rows: Array<Record<string, unknown>> = [];
  let badLines = 0;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    try {
      const row: unknown = JSON.parse(t);
      if (isPlainObject(row)) rows.push(row);
      else badLines++;
    } catch {
      badLines++;
    }
  }
  return { rows, badLines };
}

async function recordedUnits(artifactsDir: string): Promise<Set<string>> {
  const text = await readText(path.join(artifactsDir, 'cases.jsonl'));
  const units = new Set<string>();
  if (text === null) return units;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    try {
      const row: unknown = JSON.parse(t);
      if (isPlainObject(row) && typeof row['unit'] === 'string') units.add(row['unit']);
    } catch {
      // malformed case rows contribute no units
    }
  }
  return units;
}

/** Schema validation of one envelope row; returns error strings. */
function validateRow(row: Record<string, unknown>, index: number): string[] {
  const errs: string[] = [];
  const id = row['id'];
  if (typeof id !== 'string' || id === '') errs.push(`row ${index}: id must be a non-empty string`);
  if (typeof row['unit'] !== 'string' || row['unit'] === '') errs.push(`row ${index}: unit must be a non-empty string`);
  const createdAt = row['createdAt'];
  if (typeof createdAt !== 'string' || Number.isNaN(Date.parse(createdAt))) errs.push(`row ${index}: createdAt must be an ISO-8601 string`);
  const budget = row['budgetTokens'];
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget <= 0) errs.push(`row ${index}: budgetTokens must be a positive finite number`);
  const contract = row['outputContract'];
  if (!isPlainObject(contract) || !Array.isArray(contract['requireMarkers'])
    || !contract['requireMarkers'].every((mk) => typeof mk === 'string') || contract['requireTypeEvidence'] !== true) {
    errs.push(`row ${index}: outputContract must carry requireMarkers: string[] and requireTypeEvidence: true`);
  }
  return errs;
}

/** Round-trip: parse -> stringify -> parse must be a stable identity. */
function roundtripStable(row: Record<string, unknown>, index: number): string | null {
  try {
    const once = JSON.parse(JSON.stringify(row)) as unknown;
    const twice = JSON.parse(JSON.stringify(once)) as unknown;
    if (JSON.stringify(once) !== JSON.stringify(twice)) return `row ${index}: JSON round-trip is not stable`;
    return null;
  } catch (err) {
    return `row ${index}: not JSON-round-trippable: ${String(err)}`;
  }
}

const envelopeCheck: GateCheck = {
  id: 'ai-task-envelope:schema',
  name: 'Task envelope schema',
  severity: 'error',
  description: 'Validates .ta/agent-tasks.jsonl envelopes against the envelope schema, checks JSON round-trip stability, and flags drift against recorded units.',
  async run(gctx: GateContext): Promise<CheckResult> {
    const id = 'ai-task-envelope:schema';
    try {
      const file = path.join(gctx.config.artifactsDir, 'agent-tasks.jsonl');
      const { rows, badLines } = await readEnvelopes(file);
      if (rows.length === 0) {
        return res(id, 'skip', 'no task envelopes at .ta/agent-tasks.jsonl — run `ta agents` to mint them', []);
      }
      const details: string[] = [];
      if (badLines > 0) details.push(`${badLines} malformed envelope line(s) skipped`);
      let schemaErrors = 0;
      let tripErrors = 0;
      rows.forEach((row, index) => {
        for (const err of validateRow(row, index)) {
          schemaErrors++;
          details.push(err);
        }
        const trip = roundtripStable(row, index);
        if (trip !== null) {
          tripErrors++;
          details.push(trip);
        }
      });
      const units = await recordedUnits(gctx.config.artifactsDir);
      const drifted = rows.filter((r) => typeof r['unit'] === 'string' && units.size > 0 && !units.has(r['unit']));
      for (const d of drifted) details.push(`drift: envelope unit '${String(d['unit'])}' no longer has recorded cases`);
      if (schemaErrors + badLines > 0) {
        return res(id, 'fail', `${schemaErrors} schema error(s) and ${badLines} malformed line(s) across ${rows.length} envelope(s)`, details.slice(0, 12));
      }
      if (tripErrors > 0) {
        return res(id, 'fail', `${tripErrors} envelope(s) failed the JSON round-trip stability check`, details.slice(0, 12));
      }
      if (drifted.length > 0) {
        return res(id, 'warn', `${rows.length} envelope(s) valid; ${drifted.length} drifted from recorded units`, details.slice(0, 12));
      }
      return res(id, 'pass', `${rows.length} envelope(s) valid against the schema, round-trip stable, and in sync with recorded units`, details);
    } catch (err) {
      return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
    }
  },
};

const m: Module = {
  id: 'ai-task-envelope',
  name: 'Task Envelope',
  category: 'ai',
  description:
    'Validates machine-readable agent task envelopes against their schema with a gate check: required keys and types, JSON round-trip stability, and drift against the units that still have recorded cases.',
  keywords: ['envelope', 'schema', 'validate', 'roundtrip', 'drift', 'gate'],
  features: [
    { id: 'ai-task-envelope:schema', name: 'Envelope schema', description: 'The envelope schema (id/unit non-empty strings, ISO createdAt, positive finite budgetTokens, outputContract with requireMarkers + requireTypeEvidence) is enforced row by row.', kind: 'policy' },
    { id: 'ai-task-envelope:validate', name: 'Validate', description: 'The gate check parses .ta/agent-tasks.jsonl, counts malformed lines, and fails on any schema violation with row-indexed details.', kind: 'check' },
    { id: 'ai-task-envelope:roundtrip', name: 'Round-trip', description: 'Every envelope must survive JSON parse→stringify→parse with a byte-stable second serialization; anything else fails the gate.', kind: 'check' },
    { id: 'ai-task-envelope:drift-check', name: 'Drift check', description: 'Envelope units are cross-checked against cases.jsonl: an envelope whose unit lost all recorded cases is reported as drift (warn).', kind: 'detector' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(envelopeCheck);
    } catch (err) {
      ctx.log.warn(`ai-task-envelope: check registration failed: ${String(err)}`);
    }
  },
};

export default m;
