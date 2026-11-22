import type { DiffRule, Module } from '../../types.js';

/**
 * Looser floating-point tolerance for `ta diff`.
 *
 * The core engine accepts numbers within a 1e-9 relative epsilon. This rule
 * claims finite number pairs with a 1e-6 relative epsilon plus explicit
 * guards at the subnormal and overflow boundaries.
 *
 * TRADEOFF (documented, deliberate): 1e-6 relative spans roughly 4.5e9 ULPs of
 * an IEEE-754 double (2^-52 ≈ 2.22e-16), about three orders of magnitude wider
 * than the core's 1e-9 (≈ 4.5e6 ULPs). It absorbs cross-pipeline FP noise
 * (FMA contraction, x87 80-bit intermediates, libm implementation drift) but
 * masks genuine small drift that the exact/float profiles would flag.
 * When the configured profile is exact (floatRelEps = 0) the rule declines so
 * byte-exact semantics win. Note that profile overrides passed on the CLI
 * (`ta diff --profile exact`) mutate a per-run options copy that plugin rules
 * cannot see — set the profile in ta.config.json for rule-visible behavior.
 *
 * The rule never claims NaN pairs, zero-valued pairs, or pairs whose zero sign
 * bits differ — diff-nan-classes and diff-minus-zero own those semantics
 * (the rule chain is first-match-wins and this module sorts before both).
 */

const REL_EPS = 1e-6;
const ABS_FLOOR = 1e-12;
const MIN_NORMAL = 2.2250738585072014e-308; // smallest normal double
const MIN_SUBNORMAL = 5e-324;               // smallest subnormal double
const SUBNORMAL_ULP_BUDGET = 4;
const ULP_NOTE_THRESHOLD = 1e6;
const ULP_NOTE_LIMIT = 16; // rate-limit near-threshold annotations per process

/** Size of one ULP at the magnitude of x (approximation valid for normals). */
function ulpSize(x: number): number {
  const mag = Math.max(Math.abs(x), MIN_SUBNORMAL);
  return Math.pow(2, Math.floor(Math.log2(mag)) - 52);
}

/** Distance between two doubles measured in ULPs at their own magnitude. */
function ulpDistance(a: number, b: number): number {
  if (a === b) return 0;
  return Math.abs(a - b) / ulpSize(Math.max(Math.abs(a), Math.abs(b)));
}

const m: Module = {
  id: 'diff-float-tolerance',
  name: 'Float Tolerance (1e-6)',
  category: 'diff',
  description: 'Widens numeric tolerance to a 1e-6 relative epsilon with an absolute floor, subnormal guard, and exponent clamping.',
  keywords: ['float', 'epsilon', 'ulp', 'subnormal', 'tolerance', 'ieee754'],
  features: [
    { id: 'diff-float-tolerance:rel-eps-1e-6', name: '1e-6 relative epsilon', description: 'Numbers compare equal when |a-b| <= 1e-6 * max(|a|,|b|) — three orders of magnitude looser than the core 1e-9 profile.', kind: 'detector' },
    { id: 'diff-float-tolerance:absolute-floor', name: 'Absolute floor', description: 'Differences at or below 1e-12 compare equal regardless of magnitude, rescuing near-zero pairs where relative epsilon collapses.', kind: 'detector' },
    { id: 'diff-float-tolerance:subnormal-guard', name: 'Subnormal guard', description: 'Pairs below the smallest normal double (~2.2e-308) are compared against a budget of four subnormal ULPs instead of a relative epsilon.', kind: 'detector' },
    { id: 'diff-float-tolerance:exponent-clamp', name: 'Exponent clamp', description: 'The epsilon scale is clamped to Number.MAX_VALUE so MAX_VALUE-sized operands cannot overflow the tolerance computation.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const exactMode = ctx.config.diff.floatRelEps === 0;
    let ulpNotes = 0;
    const rule: DiffRule = {
      id: 'diff-float-tolerance',
      name: 'Float tolerance (1e-6 relative)',
      description: 'Equal when |a-b| <= 1e-6 * max(|a|,|b|), with subnormal and exponent-clamp guards.',
      applies(a, b) {
        if (typeof a !== 'number' || typeof b !== 'number') return false;
        if (exactMode) return false;
        if (Number.isNaN(a) || Number.isNaN(b)) return false;
        if (a === 0 && b === 0) return false;
        if (Object.is(a, -0) !== Object.is(b, -0)) return false;
        return true;
      },
      compare(a, b, path) {
        const x = a as number;
        const y = b as number;
        if (x === y) return true; // identical bits, including ±Infinity
        const diff = Math.abs(x - y);
        const maxAbs = Math.max(Math.abs(x), Math.abs(y));
        if (maxAbs < MIN_NORMAL) {
          // subnormal guard: relative epsilon is meaningless below MIN_NORMAL
          return diff <= SUBNORMAL_ULP_BUDGET * MIN_SUBNORMAL;
        }
        // exponent clamp: keep eps * scale finite for MAX_VALUE-sized operands
        const scale = Math.min(maxAbs, Number.MAX_VALUE);
        if (diff <= REL_EPS * scale) {
          const ulps = ulpDistance(x, y);
          if (ulps > ULP_NOTE_THRESHOLD && ulpNotes < ULP_NOTE_LIMIT) {
            ulpNotes++;
            log.debug(
              `[diff-float-tolerance] ${path}: accepted ${x} vs ${y} although ${Math.round(ulps)} ULPs apart (1e-6 ≈ 4.5e9 ULPs — documented looseness)`,
            );
          }
          return true;
        }
        if (diff <= ABS_FLOOR) {
          if (ulpNotes < ULP_NOTE_LIMIT) {
            ulpNotes++;
            log.debug(`[diff-float-tolerance] ${path}: ${x} vs ${y} accepted via the 1e-12 absolute floor`);
          }
          return true;
        }
        return false;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
