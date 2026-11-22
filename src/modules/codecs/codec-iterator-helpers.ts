import type { Codec, Module } from '../../types.js';

/**
 * codec-iterator-helpers — records iterator-helper chain state
 * (values().map(...).take(...), etc). Helpers are one-shot, so encode pulls a
 * bounded window of next() steps ({value, done} pairs) and records the exact
 * sequence; nested helper values are recursively encoded through encodeValue,
 * which flattens flatMap chains into nested {$codec} rows. Decode revives the
 * window as a fresh sync iterator.
 */
const MAX_STEPS = 64;

interface StepShape {
  value?: unknown;
  done?: unknown;
}

/** Replay object: a fresh one-shot sync iterator over the recorded steps. */
interface StepReplay {
  readonly kind: 'iterator-helper-replay';
  readonly truncated: boolean;
  next(): IteratorResult<unknown>;
  [Symbol.iterator](): StepReplay;
}

function tagOf(v: object): string {
  try {
    return Object.prototype.toString.call(v);
  } catch {
    return '[object Unknown]';
  }
}

const m: Module = {
  id: 'codec-iterator-helpers',
  name: 'Iterator Helper Codec',
  category: 'codecs',
  description: 'Records iterator-helper chains (map/filter/take/drop/flatMap over any iterator) as a bounded window of next() steps — value + done per step — and revives the sequence as a fresh iterator on decode.',
  keywords: ['iterator', 'helpers', 'generator', 'take', 'flatMap', 'codec', 'serialization'],
  features: [
    { id: 'codec-iterator-helpers:step-value', name: 'Step value', description: 'Each recorded step carries its value encoded recursively via encodeValue, so objects, typed arrays and nested values inside the chain stay lossless.', kind: 'codec' },
    { id: 'codec-iterator-helpers:done-sequence', name: 'Done sequence', description: 'Per-step done flags are preserved exactly, including the terminal {done:true} step, plus a stoppedBy marker (done | window | error) for truncated chains.', kind: 'codec' },
    { id: 'codec-iterator-helpers:next-replay', name: 'Next replay', description: 'Decode revives a fresh sync iterator whose next() replays the recorded window in order and finishes done:true, matching the recorded iteration shape.', kind: 'codec' },
    { id: 'codec-iterator-helpers:nested-flatten', name: 'Nested flatten', description: 'Step values that are themselves iterator helpers are encoded recursively through encodeValue, flattening flatMap chains into nested {$codec} rows instead of opaque blobs.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-iterator-helpers',
      name: 'Iterator Helper Codec',
      detect(value: unknown): boolean {
        if (typeof value !== 'object' || value === null) return false;
        const tag = tagOf(value);
        if (tag === '[object Iterator Helper]') return true;
        const v = value as { next?: unknown; map?: unknown; take?: unknown; drop?: unknown };
        if (typeof v.next !== 'function') return false;
        // exclude plain generators and array/string iterators
        if (tag === '[object Generator]' || tag === '[object Array Iterator]' || tag === '[object String Iterator]') {
          return false;
        }
        return typeof v.map === 'function' && typeof v.take === 'function' && typeof v.drop === 'function';
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const it = value as { next: () => StepShape };
        const steps: Array<{ value: unknown; done: boolean }> = [];
        let stoppedBy: 'done' | 'window' | 'error' = 'window';
        for (let n = 0; n < MAX_STEPS; n++) {
          let res: StepShape;
          try {
            res = it.next();
          } catch {
            stoppedBy = 'error';
            break;
          }
          const done = res === null || typeof res !== 'object' ? true : res.done === true;
          steps.push({ value: encodeValue(res === null || typeof res !== 'object' ? undefined : res.value), done });
          if (done) {
            stoppedBy = 'done';
            break;
          }
          if (n === MAX_STEPS - 1) stoppedBy = 'window';
        }
        return {
          kind: 'iterator-helper',
          steps,
          stepCount: steps.length,
          maxSteps: MAX_STEPS,
          stoppedBy,
          truncated: stoppedBy === 'window',
          note: 'iterator helpers are one-shot; the window records the exact steps observed at encode time',
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; steps?: unknown; truncated?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'iterator-helper') {
          return { $unknownCodecPayload: data };
        }
        const raw = Array.isArray(d.steps) ? d.steps : [];
        const steps: Array<{ value: unknown; done: boolean }> = raw.map((s) => {
          const step = s as StepShape;
          return { value: decodeValue(step.value), done: step.done === true };
        });
        const replay: StepReplay = {
          kind: 'iterator-helper-replay',
          truncated: d.truncated === true,
          next(): IteratorResult<unknown> {
            if (steps.length > 0) {
              const step = steps.shift() as { value: unknown; done: boolean };
              return { value: step.value, done: step.done };
            }
            return { value: undefined, done: true };
          },
          [Symbol.iterator](): StepReplay {
            return replay;
          },
        };
        return replay;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
