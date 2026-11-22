import type { DiffRule, Module } from '../../types.js';

/**
 * IEEE minus-zero enforcement for `ta diff`.
 *
 * IEEE-754 doubles carry a sign bit even for zero: `-0 === 0` is true (numeric
 * comparison ignores it) while `Object.is(-0, 0)` is false (bitwise identity).
 * The difference is observable: `1 / -0 === -Infinity`, `Math.atan2(-0, -1) ===
 * -π`, `Math.round(-0.5) === -0`, and `JSON.stringify(-0) === "0"` silently
 * drops the sign.
 *
 * When `minusZeroStrict` is on (exact profile) this rule claims every
 * zero-valued pair and enforces `-0 !== +0` via the Object.is sign-bit check,
 * explaining the IEEE consequence in the annotation. Same-sign zero pairs
 * (+0/+0, -0/-0) stay equal. When not strict the rule declines, and
 * diff-nan-classes annotates the sign-bit difference as tolerated instead.
 *
 * Note: `ta diff --profile exact` mutates a per-run options copy plugin rules
 * cannot see; set minusZeroStrict in ta.config.json for rule-visible strict
 * behavior.
 */

const m: Module = {
  id: 'diff-minus-zero',
  name: 'IEEE Minus-Zero',
  category: 'diff',
  description: 'Enforces -0 !== +0 through the Object.is sign-bit check when minusZeroStrict is on, with IEEE-754 explanations.',
  keywords: ['minus-zero', 'negative-zero', 'ieee754', 'object-is', 'sign-bit'],
  features: [
    { id: 'diff-minus-zero:ieee-minus-zero', name: 'IEEE minus-zero enforcement', description: 'In strict mode a -0/+0 pair is a divergence because IEEE-754 keeps a distinct sign bit that Object.is can detect.', kind: 'detector' },
    { id: 'diff-minus-zero:pluszero-eq', name: 'Plus-zero equality', description: '+0 vs +0 and -0 vs -0 stay equal in strict mode — no sign-bit difference exists to enforce.', kind: 'detector' },
    { id: 'diff-minus-zero:signbit-explain', name: 'Sign-bit explanation', description: 'Every flagged pair carries an annotation explaining the observable consequences (1/-0 = -Infinity, atan2(-0,-1) = -π, JSON.stringify drops the sign).', kind: 'detector' },
    { id: 'diff-minus-zero:strict-toggle', name: 'Strict toggle', description: 'The rule activates only when diff.minusZeroStrict is set, so the exact profile turns it on and float/loose leave it dormant.', kind: 'policy' },
  ],
  register(ctx) {
    const log = ctx.log;
    const strict = ctx.config.diff.minusZeroStrict;
    const rule: DiffRule = {
      id: 'diff-minus-zero',
      name: 'IEEE minus-zero enforcement',
      description: 'Object.is-based -0/+0 enforcement when minusZeroStrict is enabled.',
      applies(a, b) {
        if (typeof a !== 'number' || typeof b !== 'number') return false;
        if (!strict) return false; // non-strict: diff-nan-classes annotates instead
        // `x === 0` covers both +0 and -0 because -0 === 0 under IEEE comparison
        return a === 0 && b === 0;
      },
      compare(a, b, path) {
        const x = a as number;
        const y = b as number;
        const negX = Object.is(x, -0);
        const negY = Object.is(y, -0);
        if (negX === negY) return true; // +0/+0 or -0/-0: no sign-bit difference
        log.warn(
          `[diff-minus-zero] ${path}: -0 !== +0 under Object.is — IEEE-754 keeps a separate sign bit: ` +
            '1/-0 = -Infinity, Math.atan2(-0,-1) = -π, Math.round(-0.5) = -0, JSON.stringify(-0) = "0"',
        );
        return false;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
