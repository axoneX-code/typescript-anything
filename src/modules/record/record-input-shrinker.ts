import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, Module, ResolvedConfig } from '../../types.js';

interface ShrinkStep {
  op: 'array-halve' | 'string-halve' | 'object-key-halve';
  path: string;
  from: number;
  to: number;
}

interface Candidate {
  round: number;
  bytes: number;
  preview: string;
}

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
      // malformed line: shrink only trusts parseable rows
    }
  }
  return rows;
}

function jsonLen(v: unknown): number {
  try {
    return JSON.stringify(v)?.length ?? 0;
  } catch {
    return String(v).length;
  }
}

function previewOf(v: unknown): string {
  const s = (() => {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  })();
  return (s ?? String(v)).slice(0, 120);
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * One full delta-debugging pass: every eligible node is halved exactly once
 * (greedy ddmin with a shape-preserving predicate — kind and non-emptiness
 * never change, so the result is always a valid candidate of the same shape).
 */
function halveOnce(value: unknown, nodePath: string, steps: ShrinkStep[]): unknown {
  if (Array.isArray(value)) {
    let out: unknown[];
    if (value.length > 1) {
      const to = Math.ceil(value.length / 2);
      steps.push({ op: 'array-halve', path: nodePath, from: value.length, to });
      out = value.slice(0, to);
    } else {
      out = [...value];
    }
    return out.map((el, i) => halveOnce(el, `${nodePath}[${i}]`, steps));
  }
  if (typeof value === 'string') {
    if (value.length > 1) {
      const to = Math.ceil(value.length / 2);
      steps.push({ op: 'string-halve', path: nodePath, from: value.length, to });
      return value.slice(0, to);
    }
    return value;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    let kept = keys;
    if (keys.length > 1) {
      const to = Math.ceil(keys.length / 2);
      steps.push({ op: 'object-key-halve', path: nodePath, from: keys.length, to });
      kept = keys.slice(0, to);
    }
    const out: Record<string, unknown> = {};
    for (const k of kept) {
      out[k] = halveOnce(value[k], `${nodePath}.${k}`, steps);
    }
    return out;
  }
  return value;
}

function shrinkAll(value: unknown): { value: unknown; steps: ShrinkStep[]; candidates: Candidate[] } {
  const steps: ShrinkStep[] = [];
  const candidates: Candidate[] = [];
  let current = value;
  for (let round = 1; round <= 16; round++) {
    if (steps.length >= 128) break;
    const next = halveOnce(current, '$', steps);
    const before = jsonLen(current);
    const after = jsonLen(next);
    if (after >= before) break;
    current = next;
    candidates.push({ round, bytes: after, preview: previewOf(current) });
  }
  return { value: current, steps, candidates };
}

const shrinkCommand: CommandSpec = {
  name: 'shrink',
  summary: 'Delta-debug (halving) shrink a recorded case into a minimal candidate input report.',
  description:
    'Pure structural shrinking: halves arrays, strings and object key sets while recording every step. Re-running against the original module is not possible from evidence alone, so the result is a candidate minimal input written to .ta/shrink.json for re-recording.',
  usage: 'ta shrink --id <caseId> [--out <file>]',
  run: async (args, ctx) => {
    const idArg = typeof args.flags.id === 'string' ? args.flags.id : null;
    if (!idArg) {
      ctx.log.error('shrink requires --id <caseId> (pick one from .ta/cases.jsonl)');
      return 2;
    }
    const casesFile = artifactFile(ctx.config, 'cases.jsonl');
    const rows = await readCaseRows(casesFile);
    const row =
      rows.find((r) => String(r['id'] ?? '') === idArg) ??
      rows.find((r) => String(r['id'] ?? '').startsWith(idArg));
    if (!row) {
      ctx.log.error(`no case with id '${idArg}' in ${casesFile}`);
      return 1;
    }
    const unit = String(row['unit'] ?? '');
    const originalEncoded = row['input'];
    const decoded = ctx.app.serializer.decode(originalEncoded);
    const result = shrinkAll(decoded);
    const encoded = ctx.app.serializer.encode(result.value);
    const originalBytes = jsonLen(originalEncoded);
    const shrunkBytes = jsonLen(encoded);
    const report = {
      id: String(row['id'] ?? idArg),
      unit,
      generatedAt: new Date().toISOString(),
      originalBytes,
      shrunkBytes,
      reductionPct: originalBytes ? Math.round((1 - shrunkBytes / originalBytes) * 1000) / 10 : 0,
      stepCount: result.steps.length,
      steps: result.steps,
      candidates: result.candidates,
      candidate: encoded,
      note: 'Pure structural shrink — re-run the candidate against the original module to confirm the failure still reproduces before promoting it to a regression case.',
    };
    const out =
      typeof args.flags.out === 'string'
        ? path.resolve(ctx.config.root, String(args.flags.out))
        : artifactFile(ctx.config, 'shrink.json');
    await fsp.mkdir(path.dirname(out), { recursive: true });
    await fsp.writeFile(out, JSON.stringify(report, null, 2) + '\n', 'utf8');
    ctx.log.table([
      { metric: 'case', value: report.id },
      { metric: 'unit', value: unit },
      { metric: 'original bytes', value: String(originalBytes) },
      { metric: 'shrunk bytes', value: String(shrunkBytes) },
      { metric: 'reduction', value: `${report.reductionPct}%` },
      { metric: 'shrink steps', value: String(result.steps.length) },
    ]);
    ctx.log.info(`shrink report written to ${out}`);
    return 0;
  },
};

const m: Module = {
  id: 'record-input-shrinker',
  name: 'Input Shrinker',
  category: 'record',
  description: 'Delta-debugging structural shrinker for recorded failing cases: greedy halving of arrays, strings and key sets producing a minimal candidate input report.',
  keywords: ['shrink', 'delta-debugging', 'minimal', 'ddmin'],
  features: [
    { id: 'record-input-shrinker:delta-debug', name: 'Delta debug', description: 'Greedy ddmin-style pass that halves every eligible node per round and keeps a round only when the serialized size strictly shrinks.', kind: 'command' },
    { id: 'record-input-shrinker:array-shrink', name: 'Array shrink', description: 'Arrays are halved element-wise (first half kept) down to a single element, with every reduction recorded as an array-halve step.', kind: 'command' },
    { id: 'record-input-shrinker:string-shrink', name: 'String shrink', description: 'Strings are halved character-wise down to one character, recorded as string-halve steps at their JSON path.', kind: 'command' },
    { id: 'record-input-shrinker:candidate-report', name: 'Candidate report', description: 'Writes .ta/shrink.json with the encoded minimal candidate, per-round candidate previews and every shrink step for auditability.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(shrinkCommand);
  },
};

export default m;
