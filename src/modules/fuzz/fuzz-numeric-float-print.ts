import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-numeric-float-print — how doubles print. 0.1+0.2, the 1e-7 / 1e21
 * notation switch points, radix conversions that expose the binary mantissa,
 * denormals that flush to zero, -0 that prints as "0", NaN payloads that only
 * Object.is accepts, and MAX_SAFE_INTEGER ±1 where +1 and +2 collapse.
 */

const SUM_POOL = [0.1, 0.2, 0.3, 0.7, 1.1, 2.2, 0.19, 0.03, 1e-16, 1e17] as const;
const SWITCH_POINTS = [1e-6, 1e-7, 9.999999e-7, 1.000001e-6, 1e20, 1e21, 1e-20, 1e-21, 123456789012345678901, 5e-7] as const;
const RADIX_VALUES = [0.1, 0.2, 0.5, 1 / 3, 0.3, 255, 256, 4096] as const;

const sumsCorpus: Corpus = {
  id: 'fuzz-numeric-float-print:sums',
  name: 'Decimal sum traps',
  category: 'numeric',
  description: 'Binary-float sums whose results print as 0.30000000000000004, with round-trip checks through String().',
  generate(rng: Rng): unknown {
    const a = rng.pick(SUM_POOL);
    const b = rng.pick(SUM_POOL);
    const op = rng.pick(['+', '-', '*'] as const);
    const result = op === '+' ? a + b : op === '-' ? a - b : a * b;
    return {
      a,
      b,
      op,
      result,
      repr: String(result),
      roundTrip: Number(String(result)) === result,
      third: 1 / 3,
      thirdRoundTrip: Number(String(1 / 3)) === 1 / 3,
    };
  },
};

const notationCorpus: Corpus = {
  id: 'fuzz-numeric-float-print:notation',
  name: 'Exponential switch points',
  category: 'numeric',
  description: 'Values around the 1e-7 and 1e21 boundaries where String(number) flips notation, plus radix printing.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const value = rng.pick(SWITCH_POINTS);
      return {
        value,
        repr: String(value),
        scientific: String(value).includes('e'),
        roundTrip: Number(String(value)) === value,
      };
    }
    // (0.1).toString(2) prints the full binary mantissa — digits no decimal view ever shows.
    const value = rng.pick(RADIX_VALUES);
    const radix = rng.int(2, 36);
    return { value, radix, repr: value.toString(radix), base10: String(value) };
  },
};

const denormalCorpus: Corpus = {
  id: 'fuzz-numeric-float-print:denormal',
  name: 'Denormal doubles',
  category: 'numeric',
  description: 'Numbers below the normal range: 5e-324, halved denormals that flush to +0, and boundary normals.',
  generate(rng: Rng): unknown {
    const mv = Number.MIN_VALUE; // 5e-324, the smallest denormal
    const pool = [
      mv, mv * 2, mv * 0.5, mv * rng.int(1, 64), mv / 2, 1e-308, 2.2250738585072014e-308, 1e-320, -mv,
    ];
    const v = rng.pick(pool);
    return {
      value: v,
      repr: String(v),
      isZero: v === 0,
      objectIsZero: Object.is(v, 0),
      survivesRoundTrip: Number(String(v)) === v,
    };
  },
};

const edgesCorpus: Corpus = {
  id: 'fuzz-numeric-float-print:edges',
  name: 'Signed zero, NaN, safe-int edges',
  category: 'numeric',
  description: '-0 and NaN equality senses plus ±1 around 2^53 and the MAX_VALUE overflow ceiling.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const v = rng.pick([0, -0, NaN, 0 / 0, Number('not-a-number')]);
      return {
        value: v,
        stringified: String(v),
        strictEqualSelf: v === v,
        objectIsSelf: Object.is(v, v),
        signsDifferFromZero: Object.is(v, -0),
      };
    }
    if (mode === 1) {
      const b = Number.MAX_SAFE_INTEGER;
      const v = rng.pick([b, b - 1, b + 1, b + 2, -b, -b - 1, 2 ** 53, 2 ** 53 + 1]);
      return {
        value: v,
        isSafeInteger: Number.isSafeInteger(v),
        repr: String(v),
        hex: v.toString(16),
        adjacentCollapse: String(b + 1) === String(b + 2),
      };
    }
    const mv = Number.MAX_VALUE;
    const v = rng.pick([mv, -mv, mv * 1.0000001, -mv * 1.0000001, mv + mv]);
    return { value: v, isFinite: Number.isFinite(v), stringified: String(v), jsonForm: JSON.stringify(v) };
  },
};

const m: Module = {
  id: 'fuzz-numeric-float-print',
  name: 'Float Printing Fuzzer',
  category: 'fuzz',
  description: 'Adversarial doubles: 0.1+0.2, notation switch points, radix reprs, denormals, -0/NaN equality, and safe-integer edges.',
  keywords: ['float', 'ieee754', 'denormal', 'printing', 'fuzz'],
  features: [
    { id: 'fuzz-numeric-float-print:denormal', name: 'Denormals', description: '5e-324-class values that flush to zero under halving and still round-trip through String().', kind: 'corpus' },
    { id: 'fuzz-numeric-float-print:exponential-form', name: 'Exponential form', description: 'Switch points at 1e-7 and 1e21 plus radix conversions that expose binary mantissas.', kind: 'corpus' },
    { id: 'fuzz-numeric-float-print:minus-zero', name: 'Minus zero', description: '-0 printing as "0", Object.is verdicts, and NaN payloads equal only to themselves.', kind: 'corpus' },
    { id: 'fuzz-numeric-float-print:safe-int-edges', name: 'Safe integer edges', description: 'MAX_SAFE_INTEGER ±1 and ±2, where adjacent integers collapse into the same double.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(sumsCorpus);
    ctx.registerCorpus(notationCorpus);
    ctx.registerCorpus(denormalCorpus);
    ctx.registerCorpus(edgesCorpus);
  },
};

export default m;
