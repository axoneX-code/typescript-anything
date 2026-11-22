import type { DiffRule, Module } from '../../types.js';

/**
 * NaN value-class semantics for `ta diff`.
 *
 * - NaN vs NaN: equal under the float/loose profiles (default), flagged in
 *   exact mode (nanEquals = false). The raw 64-bit payload is inspected via a
 *   Float64/Uint32 view and reported when it differs, because IEEE-754 NaNs
 *   carry a 51-bit payload that JS comparison semantics cannot see
 *   (payload-blindness).
 * - NaN vs any finite number: never equal — different value classes.
 * - -0 vs +0: equal with a path annotation in non-strict mode
 *   (minusZeroStrict = false). In strict mode diff-minus-zero claims the pair
 *   first (it sorts earlier in the first-match-wins chain) and flags it; this
 *   rule declines zero pairs when strict so the two modules never fight.
 *
 * Note: `ta diff --profile exact` mutates a per-run options copy plugin rules
 * cannot see; set nanEquals/minusZeroStrict in ta.config.json for rule-visible
 * exact-mode behavior.
 */

const f64 = new Float64Array(1);
const u32 = new Uint32Array(f64.buffer);

/** Raw high:low 32-bit words of a double — exposes the hidden NaN payload. */
function nanBits(x: number): string {
  f64[0] = x;
  return `${u32[1].toString(2).padStart(32, '0')}:${u32[0].toString(2).padStart(32, '0')}`;
}

const m: Module = {
  id: 'diff-nan-classes',
  name: 'NaN Classes',
  category: 'diff',
  description: 'Classifies NaN vs NaN, NaN vs finite numbers, and ±0 pairs, with IEEE-754 payload-blindness reporting.',
  keywords: ['nan', 'ieee754', 'minus-zero', 'payload', 'float'],
  features: [
    { id: 'diff-nan-classes:nan-eq', name: 'NaN equals NaN', description: 'Two NaNs compare equal under the float profile; in exact mode (nanEquals=false) the pair is flagged instead.', kind: 'detector' },
    { id: 'diff-nan-classes:nan-vs-num', name: 'NaN vs number unequal', description: 'NaN against any finite number is a value-class mismatch and always divergent, in every profile.', kind: 'detector' },
    { id: 'diff-nan-classes:minuszero-note', name: 'Minus-zero note', description: '-0 vs +0 compares equal with a path annotation stating that strict mode (minusZeroStrict) would flag the exact same path.', kind: 'detector' },
    { id: 'diff-nan-classes:payload-blindness', name: 'NaN payload blindness', description: 'Inspects the raw 64-bit NaN payload through a Float64/Uint32 union view; differing payloads are reported even though JS comparison semantics cannot observe them.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const nanEquals = ctx.config.diff.nanEquals;
    const strict = ctx.config.diff.minusZeroStrict;
    const rule: DiffRule = {
      id: 'diff-nan-classes',
      name: 'NaN class semantics',
      description: 'NaN/NaN policy, NaN vs finite number, and annotated ±0 equality.',
      applies(a, b) {
        if (typeof a !== 'number' || typeof b !== 'number') return false;
        if (Number.isNaN(a) || Number.isNaN(b)) return true;
        if (a === 0 && b === 0) {
          // only sign-bit-differing zero pairs, and only when not strict
          // (diff-minus-zero claims them first in strict mode)
          return Object.is(a, -0) !== Object.is(b, -0) && !strict;
        }
        return false;
      },
      compare(a, b, path) {
        const x = a as number;
        const y = b as number;
        const nanX = Number.isNaN(x);
        const nanY = Number.isNaN(y);
        if (nanX && nanY) {
          if (!nanEquals) return false; // exact mode: NaN !== NaN is itself the divergence
          const bx = nanBits(x);
          const by = nanBits(y);
          if (bx !== by) {
            log.debug(
              `[diff-nan-classes] ${path}: NaN payloads differ bitwise (${bx} vs ${by}); ` +
                'IEEE-754 carries 51 payload bits JS cannot compare — treated equal',
            );
          }
          return true;
        }
        if (nanX || nanY) return false; // NaN vs finite number: different classes
        if (strict) return false; // defensive: diff-minus-zero normally claims first
        log.debug(
          `[diff-nan-classes] ${path}: -0 === +0 under IEEE comparison; ` +
            'strict mode (minusZeroStrict) would flag this exact path',
        );
        return true;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
