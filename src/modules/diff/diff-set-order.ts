import type { DiffRule, Module } from '../../types.js';

/**
 * Order-insensitive Set equality for `ta diff`.
 *
 * Two Sets are equal when they hold the same multiset of canonical element
 * forms — insertion order is irrelevant (order-agnostic), but duplicate
 * canonical forms are counted, never deduplicated: two distinct-but-equal
 * objects in one Set vs one in the other is a cardinality divergence
 * (duplicate cardinality check). NaN is special: SameValueZero lets a Set
 * contain at most one NaN, so canonical `nan` never forms a duplicate group.
 *
 * Canonical element forms are produced by a local bounded serializer (the
 * module contract forbids importing engine internals), so nested values are
 * compared exactly — float tolerance does NOT apply inside Set elements, which
 * matches the core engine's own canonical-set behavior.
 */

const CANON_DEPTH_CAP = 8;

/** Bounded, deterministic canonical form for any value (sorted object keys). */
function canonical(v: unknown, depth = 0): string {
  const t = typeof v;
  if (v === null) return 'null';
  if (t === 'string') return `s:${v}`;
  if (t === 'number') return Number.isNaN(v) ? 'nan' : `n:${v}`;
  if (t === 'boolean') return `b:${v}`;
  if (t === 'undefined') return 'u';
  if (t === 'bigint') return `g:${v}`;
  if (t === 'symbol') return `y:${String(v)}`;
  if (t === 'function') return `f:${(v as { name?: string }).name ?? ''}`;
  if (depth >= CANON_DEPTH_CAP) return '…'; // bounded: deeply nested forms truncate
  if (Array.isArray(v)) return `a[${v.map((e) => canonical(e, depth + 1)).join(',')}]`;
  if (v instanceof Date) return `d:${v.getTime()}`;
  if (v instanceof RegExp) return `r:${v.source}/${v.flags}`;
  if (v instanceof Map) return `m(${[...v].map((e) => canonical(e, depth + 1)).join(',')})`;
  if (v instanceof Set) return `t(${[...v].map((e) => canonical(e, depth + 1)).join(',')})`;
  if (ArrayBuffer.isView(v)) {
    const view = v as unknown as { length: number; [i: number]: unknown; constructor: { name: string } };
    const parts: string[] = [];
    for (let i = 0; i < view.length; i++) parts.push(canonical(view[i], depth + 1));
    return `${view.constructor.name}(${parts.join(',')})`;
  }
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `o{${keys.map((k) => `${JSON.stringify(k)}:${canonical(rec[k], depth + 1)}`).join(',')}}`;
}

function multisetOf(s: Set<unknown>): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of s) {
    const key = canonical(v);
    m.set(key, (m.get(key) ?? 0) + 1);
  }
  return m;
}

const m: Module = {
  id: 'diff-set-order',
  name: 'Set Order Insensitivity',
  category: 'diff',
  description: 'Compares Sets as canonical multisets: order-agnostic, with size/cardinality and duplicate-count checks.',
  keywords: ['set', 'multiset', 'order', 'cardinality', 'canonical'],
  features: [
    { id: 'diff-set-order:multiset-eq', name: 'Canonical multiset equality', description: 'Sets are equal when their canonical element multisets match exactly, regardless of insertion order.', kind: 'detector' },
    { id: 'diff-set-order:cardinality', name: 'Cardinality check', description: 'Differing Set sizes fail immediately with a cardinality annotation before canonicalization work.', kind: 'detector' },
    { id: 'diff-set-order:dup-count', name: 'Duplicate counting', description: 'Distinct elements that canonicalize identically are counted per side — duplicate groups are reported, never silently deduplicated.', kind: 'detector' },
    { id: 'diff-set-order:order-agnostic', name: 'Order-agnostic', description: 'Set insertion order never affects the verdict; {1,2} and {2,1} are the same Set mathematically and compare equal.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-set-order',
      name: 'Set multiset equality',
      description: 'Order-insensitive Set comparison via canonical multisets with duplicate cardinality checks.',
      applies(a, b) {
        return a instanceof Set && b instanceof Set;
      },
      compare(a, b, path) {
        const A = a as Set<unknown>;
        const B = b as Set<unknown>;
        if (A.size !== B.size) {
          log.debug(`[diff-set-order] ${path}: set cardinality ${A.size} vs ${B.size}`);
          return false;
        }
        const mA = multisetOf(A);
        const mB = multisetOf(B);
        if (mA.size !== mB.size) {
          log.debug(`[diff-set-order] ${path}: distinct canonical forms ${mA.size} vs ${mB.size}`);
          return false;
        }
        for (const [k, n] of mA) {
          if (mB.get(k) !== n) {
            log.debug(`[diff-set-order] ${path}: multiset mismatch at ${k.slice(0, 48)}`);
            return false;
          }
        }
        const dups = [...mA].filter(([, n]) => n > 1);
        if (dups.length > 0) {
          log.debug(
            `[diff-set-order] ${path}: ${dups.length} duplicate canonical group(s) present — counts matched on both sides`,
          );
        }
        return true;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
