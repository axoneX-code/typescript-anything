import type { Case, Serializer } from './types.js';

/**
 * Unit invocation shared by record / replay / bench / fuzz / shadow.
 * Handles arg spreading policy, async results with per-call timeout,
 * and error observation (name/message/stackFingerprint/cause).
 */

export interface UnitCallResult {
  output?: unknown;
  error?: Record<string, unknown>;
  timeout: boolean;
  durationMs: number;
}

export async function callUnit(
  fn: unknown,
  input: unknown,
  opts: { spread: boolean; timeoutMs: number },
): Promise<UnitCallResult> {
  const started = performance.now();
  if (typeof fn !== 'function') {
    return { error: { name: 'NotAFunction', message: `unit is ${typeof fn}, not callable` }, timeout: false, durationMs: 0 };
  }
  const args = opts.spread && Array.isArray(input) ? [...input] : [input];
  let timer: NodeJS.Timeout | undefined;
  try {
    let out = (fn as (...a: unknown[]) => unknown)(...args);
    if (out !== null && out !== undefined && typeof (out as { then?: unknown }).then === 'function') {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error(`unit exceeded ${opts.timeoutMs}ms`);
          (err as Error & { name: string }).name = 'TimeoutError';
          reject(err);
        }, opts.timeoutMs);
      });
      out = await Promise.race([out as Promise<unknown>, timeoutPromise]);
    }
    return { output: out, timeout: false, durationMs: performance.now() - started };
  } catch (err) {
    return { error: encodeObservedError(err), timeout: (err as Error)?.name === 'TimeoutError', durationMs: performance.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function encodeObservedError(err: unknown): Record<string, unknown> {
  if (err instanceof Error) {
    const row: Record<string, unknown> = { name: err.name, message: err.message, stackFingerprint: stackHash(err.stack ?? '') };
    const cause = (err as Error & { cause?: unknown }).cause;
    if (cause !== undefined) row.cause = encodeObservedError(cause);
    return row;
  }
  return { name: 'NonErrorThrow', message: String(err) };
}

function stackHash(stack: string): string {
  const lines = stack.split('\n').filter((l) => l.trim().startsWith('at')).slice(0, 8);
  let h = 0x811c9dc5;
  const s = lines.join('\n');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Decode a stored case (input/output/error fields) into live values. */
export function decodeCase(c: Case, serializer: Serializer): Case {
  return {
    ...c,
    input: serializer.decode(c.input),
    output: c.output === undefined ? undefined : serializer.decode(c.output),
    error: c.error === undefined ? undefined : serializer.decode(c.error) as Case['error'],
  };
}

/** Deterministic built-in input generator used when no corpora cover a shape. */
export function builtinInput(kind: number, seed: number): unknown {
  switch (kind % 16) {
    case 0: return 42;
    case 1: return 0.1 + 0.2;
    case 2: return -0;
    case 3: return NaN;
    case 4: return 'hello';
    case 5: return '';
    case 6: return '🚀 İstanbul é合';
    case 7: return true;
    case 8: return false;
    case 9: return null;
    case 10: return undefined;
    case 11: return [1, 2, 3];
    case 12: return { a: 1, b: 'two', c: null };
    case 13: return new Date(seed);
    case 14: return new Map<string, unknown>([['k', 'v'], ['n', 1]]);
    case 15: return new Set(['x', 'y']);
  }
}
