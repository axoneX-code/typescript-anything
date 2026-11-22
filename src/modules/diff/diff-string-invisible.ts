import type { DiffRule, Module } from '../../types.js';

/**
 * Invisible-character tolerance for `ta diff`.
 *
 * Strings whose ONLY difference is zero-width characters — U+200B ZWSP,
 * U+200C ZWNJ, U+200D ZWJ, U+FEFF BOM/ZWNBSP, U+2060 WORD JOINER — are
 * accepted as equal with a warning that reports every ignored character and
 * its count (invisible-report). A difference that is nothing but a leading
 * U+FEFF gets its own BOM-tolerant note.
 *
 * Bidi/RTL control marks — U+200E LRM, U+200F RLM, U+061C ALM — are NOT
 * tolerated: they change rendering order (visual spoofing territory). Strings
 * that differ only in bidi marks are claimed and flagged with an explicit
 * rtl-mark-audit explanation; strings that merely CONTAIN bidi marks are
 * audited with a warning whenever the pair is accepted.
 */

const ZERO_WIDTH = ['\u200B', '\u200C', '\u200D', '\uFEFF', '\u2060'];
const RTL_MARKS = ['\u200E', '\u200F', '\u061C'];
const zwSet = new Set<string>(ZERO_WIDTH);
const rtlSet = new Set<string>(RTL_MARKS);
const allInvisible = new Set<string>([...ZERO_WIDTH, ...RTL_MARKS]);

function stripOf(s: string, set: Set<string>): string {
  return s.split('').filter((c) => !set.has(c)).join('');
}

function countsOf(s: string, set: Set<string>): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of s.split('')) {
    if (set.has(c)) m.set(c, (m.get(c) ?? 0) + 1);
  }
  return m;
}

function codePointOf(c: string): string {
  return `U+${c.codePointAt(0)?.toString(16).toUpperCase().padStart(4, '0') ?? '????'}`;
}

const m: Module = {
  id: 'diff-string-invisible',
  name: 'Invisible String Tolerance',
  category: 'diff',
  description: 'Tolerates zero-width-only string differences with reporting; flags bidi/RTL-mark-only differences and audits marks in accepted pairs.',
  keywords: ['zero-width', 'invisible', 'bom', 'rtl', 'bidi', 'spoofing'],
  features: [
    { id: 'diff-string-invisible:zero-width-tolerant', name: 'Zero-width tolerance', description: 'Strings differing only in U+200B/200C/200D/U+FEFF/U+2060 compare equal with an annotation listing every ignored character.', kind: 'detector' },
    { id: 'diff-string-invisible:bom-tolerant', name: 'BOM tolerance', description: 'A difference that is nothing but a leading U+FEFF byte-order mark is tolerated with a dedicated note.', kind: 'detector' },
    { id: 'diff-string-invisible:invisible-report', name: 'Invisible report', description: 'Accepted pairs are annotated with per-character counts of each ignored zero-width code point on both sides.', kind: 'detector' },
    { id: 'diff-string-invisible:rtl-mark-audit', name: 'RTL mark audit', description: 'Bidi control marks (U+200E/U+200F/U+061C) are never tolerated — differences consisting only of them are flagged, and their presence in accepted pairs is audited.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-string-invisible',
      name: 'Invisible-character tolerance',
      description: 'Zero-width-only differences tolerated with warnings; bidi-mark-only differences flagged.',
      applies(a, b) {
        if (typeof a !== 'string' || typeof b !== 'string') return false;
        if (a === b) return false;
        if (stripOf(a, zwSet) === stripOf(b, zwSet)) return true; // zero-width-only diff
        return stripOf(a, allInvisible) === stripOf(b, allInvisible); // bidi-including diff → flag
      },
      compare(a, b, path) {
        const x = a as string;
        const y = b as string;
        if (stripOf(x, zwSet) === stripOf(y, zwSet)) {
          const ca = countsOf(x, zwSet);
          const cb = countsOf(y, zwSet);
          const report = ZERO_WIDTH.map((c) => `${codePointOf(c)}×${(ca.get(c) ?? 0) + (cb.get(c) ?? 0)}`)
            .filter((t) => !t.endsWith('×0'))
            .join(' ');
          log.debug(`[diff-string-invisible] ${path}: equal after ignoring zero-width chars (${report})`);
          if (x.replace(/^\uFEFF/, '') === y.replace(/^\uFEFF/, '') && (x.startsWith('\uFEFF') || y.startsWith('\uFEFF'))) {
            log.debug(`[diff-string-invisible] ${path}: BOM-only difference tolerated (leading U+FEFF)`);
          }
          const rtlTotal = RTL_MARKS.reduce((n, c) => n + (countsOf(x, rtlSet).get(c) ?? 0) + (countsOf(y, rtlSet).get(c) ?? 0), 0);
          if (rtlTotal > 0) {
            log.warn(
              `[diff-string-invisible] ${path}: string contains ${rtlTotal} bidi/RTL control mark(s) (U+200E/U+200F/U+061C) — audit for visual spoofing`,
            );
          }
          return true;
        }
        log.warn(
          `[diff-string-invisible] ${path}: strings differ ONLY in bidi control marks (U+200E/U+200F/U+061C) — ` +
            'these change rendering direction and are NOT tolerated',
        );
        return false;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
