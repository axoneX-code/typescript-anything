import type { DiffRule, Module } from '../../types.js';

/**
 * Plain-object key insertion order for `ta diff`.
 *
 * JS objects preserve string-key insertion order (except integer-like keys,
 * which sort numerically first — a JS spec detail this rule inherits for free
 * from Object.keys). The core engine always compares objects with SORTED keys,
 * so key order is invisible to it. This rule claims exactly the pairs where
 * both sides have identical key SETS but different insertion SEQUENCES:
 *
 * - ignoreKeyOrder = true (default): equal, with a moved-keys annotation
 *   listing every key whose index changed;
 * - ignoreKeyOrder = false: flagged as divergent — strict insertion-order
 *   semantics the core does not provide.
 *
 * Only plain objects (Object.prototype or null prototype) are claimed; Maps,
 * Sets, Dates, RegExps, Errors, typed arrays and class instances fall through
 * to the core. Note: `ta diff --profile exact` mutates a per-run options copy
 * plugin rules cannot see; set ignoreKeyOrder in ta.config.json for
 * rule-visible strict behavior.
 */

function isPlainish(v: unknown): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Canonical sorted key sequence — the sort-normalized form of a key list. */
function sortedKeySeq(v: Record<string, unknown>): string {
  return Object.keys(v).sort().join('\u0000');
}

/** Keys whose insertion index differs between the two sequences. */
function movedKeys(ka: string[], kb: string[]): string[] {
  const moved: string[] = [];
  const posB = new Map(kb.map((k, i) => [k, i] as const));
  ka.forEach((k, i) => {
    const j = posB.get(k);
    if (j !== undefined && j !== i) moved.push(`${k}:${i}→${j}`);
  });
  return moved;
}

const m: Module = {
  id: 'diff-key-order',
  name: 'Key Insertion Order',
  category: 'diff',
  description: 'Compares plain-object key insertion sequences: reports moved keys, flags them in strict mode, equal-with-annotation otherwise.',
  keywords: ['key-order', 'insertion-order', 'object', 'moved-keys', 'normalize'],
  features: [
    { id: 'diff-key-order:key-sequence', name: 'Key sequence comparison', description: 'Claims object pairs whose key sets are identical but whose insertion sequences differ, and compares them positionally.', kind: 'detector' },
    { id: 'diff-key-order:moved-keys', name: 'Moved-keys report', description: 'Lists every key that changed insertion index (a:0→2 notation) in the comparison annotation.', kind: 'detector' },
    { id: 'diff-key-order:insertion-order', name: 'Insertion-order semantics', description: 'With ignoreKeyOrder=false, reordered keys are a divergence — strictness the sorted-key core comparison cannot express.', kind: 'detector' },
    { id: 'diff-key-order:sort-normalize', name: 'Sort normalization', description: 'Key sets are verified equal through a sorted canonical key sequence before the pair is claimed.', kind: 'utility' },
  ],
  register(ctx) {
    const log = ctx.log;
    const ignoreKeyOrder = ctx.config.diff.ignoreKeyOrder;
    const rule: DiffRule = {
      id: 'diff-key-order',
      name: 'Plain-object key insertion order',
      description: 'Insertion-order comparison for plain objects with identical key sets.',
      applies(a, b) {
        if (!isPlainish(a) || !isPlainish(b)) return false;
        const A = a as Record<string, unknown>;
        const B = b as Record<string, unknown>;
        const ka = Object.keys(A);
        const kb = Object.keys(B);
        if (ka.length !== kb.length) return false;
        if (sortedKeySeq(A) !== sortedKeySeq(B)) return false; // key SETS must match
        return ka.join('\u0000') !== kb.join('\u0000'); // sequences must differ
      },
      compare(a, b, path, recurse) {
        const A = a as Record<string, unknown>;
        const B = b as Record<string, unknown>;
        const ka = Object.keys(A);
        const kb = Object.keys(B);
        const moved = movedKeys(ka, kb);
        if (!ignoreKeyOrder) {
          log.warn(
            `[diff-key-order] ${path}: key insertion order differs (${moved.join(', ') || 'integer-like keys reordered'}) and ignoreKeyOrder=false — flagged`,
          );
          return false;
        }
        log.debug(`[diff-key-order] ${path}: keys moved, equal under ignoreKeyOrder (${moved.join(', ')})`);
        for (const k of ka) {
          if (!recurse(A[k], B[k], `${path}['${k}']`)) return false;
        }
        return true;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
