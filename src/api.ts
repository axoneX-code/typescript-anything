import { createSerializer } from './codecs-core.js';
import { appendJsonl, readJsonl, sha256Hex } from './util.js';
import { canonicalString } from './canonical.js';
import type { Case, CaseError } from './types.js';

/**
 * Public harness API (importable as 'typescript-anything/api').
 *
 * Recording scripts call `taRecord(unit, fn, inputs)` — or hand-roll with
 * `capture()` + `recordCase()` — to append losslessly-encoded cases to the
 * JSONL path in TA_CASES_FILE (default: .ta/cases.jsonl).
 */

const serializer = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });

export function casesFile(): string {
  return process.env.TA_CASES_FILE ?? '.ta/cases.jsonl';
}

export function encodeValue(value: unknown): unknown {
  return serializer.encode(value);
}

export function decodeValue(data: unknown): unknown {
  return serializer.decode(data);
}

/** Run fn(input) and observe output or thrown error (never throws itself). */
export function capture<A extends unknown[], R>(fn: (...args: A) => R, input: unknown): { output?: unknown; error?: CaseError; timedOut?: boolean } {
  try {
    const args = (Array.isArray(input) ? input : [input]) as A;
    const out = fn(...args);
    if (out instanceof Promise) {
      // harness API is synchronous by design; async units should be recorded
      // through `ta record` in-process mode which handles promises.
      return { output: { $async: 'unawaited' } };
    }
    return { output: out };
  } catch (err) {
    return { error: encodeError(err) };
  }
}

function encodeError(err: unknown): CaseError {
  if (err instanceof Error) {
    const e: CaseError = {
      name: err.name,
      message: err.message,
      stackFingerprint: fingerprint(err.stack ?? ''),
    };
    const cause = (err as Error & { cause?: unknown }).cause;
    if (cause !== undefined) e.cause = encodeError(cause);
    return e;
  }
  return { name: 'NonErrorThrow', message: String(err) };
}

function fingerprint(stack: string): string {
  const lines = stack.split('\n').filter((l) => l.trim().startsWith('at')).slice(0, 8);
  let h = 0x811c9dc5;
  const s = lines.join('\n');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function recordCase(unit: string, input: unknown, observed: { output?: unknown; error?: CaseError }): Case {
  const encodedInput = serializer.encode(input);
  const row: Case = {
    id: caseId(unit, encodedInput),
    unit,
    input: encodedInput,
    ts: Date.now(),
  };
  if (observed.error) row.error = observed.error;
  else row.output = serializer.encode(observed.output);
  void appendJsonl(casesFile(), row);
  return row;
}

/** Record one unit over many inputs. Returns the number of recorded cases. */
export function taRecord<A extends unknown[], R>(unit: string, fn: (...args: A) => R, inputs: unknown[]): number {
  let n = 0;
  for (const input of inputs) {
    const observed = capture(fn, input);
    recordCase(unit, input, observed);
    n++;
  }
  return n;
}

export function caseId(unit: string, encodedInput: unknown): string {
  return sha256Hex(unit + '\n' + canonicalString(encodedInput)).slice(0, 24);
}

/** Read every recorded case (decoded inputs/outputs) from a JSONL file. */
export async function loadCases(file = casesFile()): Promise<Case[]> {
  const rows = await readJsonl(file);
  return rows.filter((r): r is Case => !!r && typeof (r as Case).unit === 'string') as Case[];
}
