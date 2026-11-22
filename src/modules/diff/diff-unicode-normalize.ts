import type { DiffRule, Module } from '../../types.js';

/**
 * Unicode normalization fallback for `ta diff`.
 *
 * Two strings are equal when ANY of the four Unicode normalization forms
 * (NFC/NFD/NFKC/NFKD) makes them identical — the all-forms fallback is wider
 * than the core engine, which only tries the single configured form.
 *
 * HOMOGLYPH RISK (documented): NFC/NFD only fold canonically-equivalent
 * sequences (combining-mark composition and ordering); NFKC/NFKD additionally
 * fold compatibility equivalents (① = 1, ﬁ = fi, Ａ = A, ㍿ = 株式会社). Pairs
 * that match ONLY under a compatibility form are accepted with a warning —
 * distinct code points that render identically are being treated as equal.
 * True homoglyphs (Cyrillic 'а' vs Latin 'a') are NOT normalization-equivalent
 * and remain divergent, which is exactly what a security-conscious diff wants.
 */

const FORMS = ['NFC', 'NFD', 'NFKC', 'NFKD'] as const;
type Form = (typeof FORMS)[number];

/** The first normalization form under which a and b become identical. */
function matchingForm(a: string, b: string): Form | null {
  for (const f of FORMS) {
    if (a.normalize(f) === b.normalize(f)) return f;
  }
  return null;
}

const m: Module = {
  id: 'diff-unicode-normalize',
  name: 'Unicode Normalize (all forms)',
  category: 'diff',
  description: 'Strings are equal when any of NFC/NFD/NFKC/NFKD makes them identical, with homoglyph and combining-order annotations.',
  keywords: ['unicode', 'normalize', 'nfc', 'nfkc', 'homoglyph', 'combining'],
  features: [
    { id: 'diff-unicode-normalize:nfc-nfd-eq', name: 'Canonical equivalence', description: 'Strings equal under NFC or NFD are accepted — canonical composition/reordering differences are tolerated.', kind: 'detector' },
    { id: 'diff-unicode-normalize:all-forms-fallback', name: 'All-forms fallback', description: 'Tries NFC, NFD, NFKC, and NFKD in order instead of the single configured core form, accepting a pair if any form matches.', kind: 'detector' },
    { id: 'diff-unicode-normalize:homoglyph-warn', name: 'Homoglyph warning', description: 'Pairs that match only under a compatibility form (NFKC/NFKD) — ①/1, ﬁ/fi, Ａ/A — are accepted with a visual-spoofing warning.', kind: 'detector' },
    { id: 'diff-unicode-normalize:combining-order', name: 'Combining-order note', description: 'Differences that vanish under canonical normalization are reported as combining-mark composition/order differences only.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-unicode-normalize',
      name: 'Unicode normalization fallback',
      description: 'Equal when any of the four normalization forms matches.',
      applies(a, b) {
        if (typeof a !== 'string' || typeof b !== 'string') return false;
        if (a === b) return false; // identical strings: let the core fast path win
        return matchingForm(a, b) !== null;
      },
      compare(a, b, path) {
        const x = a as string;
        const y = b as string;
        const form = matchingForm(x, y);
        if (form === null) return false; // defensive: applies() already filtered
        const nfcEqual = x.normalize('NFC') === y.normalize('NFC');
        if (!nfcEqual) {
          log.warn(
            `[diff-unicode-normalize] ${path}: equal only under ${form} (compatibility) — ` +
              'homoglyph risk: distinct code points that render identically (①/1, ﬁ/fi, Ａ/A) are treated as equal',
          );
        } else if (x !== y) {
          log.debug(
            `[diff-unicode-normalize] ${path}: difference is combining-mark composition/order only (canonical equivalence via ${form})`,
          );
        }
        return true;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
