import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-numeric-division — sign and range semantics under division. The
 * INT_MIN/-1 analog in BigInt (-(2^63)/-1 wraps back to INT_MIN when narrowed
 * to Int64), 1/-0 → -Infinity while 0/-0 → NaN, Math.trunc vs Math.floor on
 * negatives, and modulo keeping the dividend's sign. All values computed live.
 */

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const INT32_MIN = -(2n ** 31n);
const ZERO_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [1, -0], [-1, 0], [-1, -0],
  [0, 0], [0, -0], [-0, 0], [-0, -0],
  [5, -0], [-0, 5], [0, -5], [7, 0],
];
const ROUND_POOL = [-0.5, -1.5, -2.5, -3.5, -1.1, -0.9, -2.2, -4.5] as const;
const MODULO_PAIRS: ReadonlyArray<readonly [number, number]> = [
  [-5, 3], [5, -3], [-5, -3], [5, 3], [-5.5, 2], [5.5, -2], [-7, 2.5], [7, -2.5],
];

const intWrapsCorpus: Corpus = {
  id: 'fuzz-numeric-division:int-wraps',
  name: 'INT_MIN / -1 analogs',
  category: 'numeric',
  description: 'BigInt quotients one past the signed range that wrap when narrowed via BigInt.asIntN, plus the float side that stays fine.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // -(2^63) / -1 = 2^63 — one past INT64_MAX; narrowing wraps back to INT64_MIN.
      const q = INT64_MIN / -1n;
      return {
        a: INT64_MIN,
        b: -1n,
        quotient: q,
        asInt64: BigInt.asIntN(64, q),
        asUint64: BigInt.asUintN(64, q),
        overflowsInt64: q > INT64_MAX,
      };
    }
    if (mode === 1) {
      // Same shape at 32 bits: INT32_MIN/-1 wraps through asIntN.
      const q = INT32_MIN / -1n;
      const a = rng.pick([-2147483648, -(2 ** 31), -9223372036854775808]);
      return {
        a,
        b: -1,
        floatQuotient: a / -1,
        floatFits: Number.isFinite(a / -1),
        floatAsInt32: a | 0,
        bigintQuotient: q,
        bigintAsInt32: BigInt.asIntN(32, q),
      };
    }
    // BigInt modulo shares the dividend-sign rule with Number.
    const a = rng.pick([-5n, 5n, -7n, 7n, -13n, 13n] as const);
    const b = rng.pick([3n, -3n, 4n] as const);
    return {
      a,
      b,
      quotient: a / b,
      remainder: a % b,
      identityHolds: b * (a / b) + (a % b) === a,
    };
  },
};

const signedZeroCorpus: Corpus = {
  id: 'fuzz-numeric-division:signed-zero-div',
  name: 'Division by ±0',
  category: 'numeric',
  description: '1/0 vs 1/-0 vs 0/0: Infinity, -Infinity, and NaN, while Object.is insists 0 and -0 differ.',
  generate(rng: Rng): unknown {
    const [a, b] = rng.pick(ZERO_PAIRS);
    const quotient = a / b;
    return {
      a,
      b,
      quotient,
      quotientString: String(quotient),
      isNegZeroQuotient: Object.is(quotient, -0),
      isNaNQuotient: Number.isNaN(quotient),
      objectIsOperands: Object.is(a, b),
    };
  },
};

const roundingCorpus: Corpus = {
  id: 'fuzz-numeric-division:rounding-modulo',
  name: 'Trunc/floor/modulo on negatives',
  category: 'numeric',
  description: 'Math.trunc(-0.5) → -0 where floor gives -1, round ties toward +Infinity, and % preserves the dividend sign.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const v = rng.pick(ROUND_POOL);
      return {
        value: v,
        trunc: Math.trunc(v),
        floor: Math.floor(v),
        ceil: Math.ceil(v),
        round: Math.round(v),
        truncIsMinusZero: Object.is(Math.trunc(v), -0),
        roundMinusFloor: Math.round(v) - Math.floor(v),
      };
    }
    const [a, b] = rng.pick(MODULO_PAIRS);
    return {
      a,
      b,
      rem: a % b,
      remSign: Math.sign(a % b),
      truncatedQuotient: Math.trunc(a / b),
      flooredQuotient: Math.floor(a / b),
      truncatedIdentity: b * Math.trunc(a / b) + (a % b) === a,
    };
  },
};

const m: Module = {
  id: 'fuzz-numeric-division',
  name: 'Numeric Division Fuzzer',
  category: 'fuzz',
  description: 'INT_MIN/-1 BigInt wraps, ±0 division sign traps, trunc-vs-floor on negatives, and dividend-signed modulo.',
  keywords: ['division', 'bigint', 'negative-zero', 'modulo', 'rounding', 'fuzz'],
  features: [
    { id: 'fuzz-numeric-division:bigint-wrap', name: 'BigInt wrap', description: '-(2^63)/-1 and -(2^31)/-1 quotients that wrap when narrowed through BigInt.asIntN.', kind: 'corpus' },
    { id: 'fuzz-numeric-division:div-by-minuszero', name: 'Division by -0', description: 'Signed-zero operand pairs producing ±Infinity and NaN under one operator.', kind: 'corpus' },
    { id: 'fuzz-numeric-division:trunc-floor-neg', name: 'Trunc vs floor', description: 'Negative values where trunc, floor, ceil, and round disagree, including trunc → -0.', kind: 'corpus' },
    { id: 'fuzz-numeric-division:modulo-sign', name: 'Modulo sign', description: '(-5)%3 → -2 and 5%(-3) → 2 — the dividend-signed remainder with both quotient identities.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(intWrapsCorpus);
    ctx.registerCorpus(signedZeroCorpus);
    ctx.registerCorpus(roundingCorpus);
  },
};

export default m;
