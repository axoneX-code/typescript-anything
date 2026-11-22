import type { DiffRule, Module } from '../../types.js';

/**
 * Map order semantics for `ta diff`.
 *
 * Default (setOrderInsensitive = true): two Maps are equal when they hold the
 * same multiset of canonical [key, value] entries — entry order is irrelevant.
 * Canonical entry forms come from a local bounded serializer (the module
 * contract forbids importing engine internals), so nested values compare
 * exactly, matching the core engine's own order-insensitive Map behavior.
 *
 * Order-SENSITIVE mode (setOrderInsensitive = false): the rule walks both
 * entry sequences index-wise and reports the first-divergence index — the
 * first position where the keys differ — before flagging. Values at matching
 * positions go through `recurse`, so tolerance rules still apply.
 *
 * Note: `ta diff --profile exact` mutates a per-run options copy plugin rules
 * cannot see; set setOrderInsensitive in ta.config.json for rule-visible
 * order-sensitive behavior.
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
  if (depth >= CANON_DEPTH_CAP) return '…';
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

function entryMultiset(map: Map<unknown, unknown>): Map<string, number> {
  const m = new Map<string, number>();
  for (const [k, v] of map) {
    const key = canonical([k, v]);
    m.set(key, (m.get(key) ?? 0) + 1);
  }
  return m;
}

const m: Module = {
  id: 'diff-map-order',
  name: 'Map Order Semantics',
  category: 'diff',
  description: 'Compares Maps as entry multisets by default, and detects the first-divergence entry index in order-sensitive mode.',
  keywords: ['map', 'order', 'multiset', 'entry', 'divergence-index'],
  features: [
    { id: 'diff-map-order:entry-multiset', name: 'Entry multiset equality', description: 'Maps are equal when their canonical [key,value] entry multisets match, regardless of insertion order.', kind: 'detector' },
    { id: 'diff-map-order:key-order-strict', name: 'Key-order strict mode', description: 'With setOrderInsensitive=false, differing entry key sequences are flagged as divergent.', kind: 'detector' },
    { id: 'diff-map-order:first-divergence', name: 'First-divergence index', description: 'Order-sensitive mode reports the exact entry index where the two key sequences first differ.', kind: 'detector' },
    { id: 'diff-map-order:size-guard', name: 'Size guard', description: 'Differing Map sizes fail immediately with a size annotation before any canonicalization work.', kind: 'detector' },
  ],
  register(ctx) {
    const log = ctx.log;
    const orderInsensitive = ctx.config.diff.setOrderInsensitive;
    const rule: DiffRule = {
      id: 'diff-map-order',
      name: 'Map entry-order semantics',
      description: 'Order-insensitive entry multiset comparison, or first-divergence detection in strict mode.',
      applies(a, b) {
        return a instanceof Map && b instanceof Map;
      },
      compare(a, b, path, recurse) {
        const A = a as Map<unknown, unknown>;
        const B = b as Map<unknown, unknown>;
        if (A.size !== B.size) {
          log.debug(`[diff-map-order] ${path}: map size ${A.size} vs ${B.size}`);
          return false;
        }
        if (orderInsensitive) {
          const mA = entryMultiset(A);
          const mB = entryMultiset(B);
          if (mA.size !== mB.size) return false;
          for (const [k, n] of mA) {
            if (mB.get(k) !== n) return false;
          }
          return true;
        }
        // order-SENSITIVE: locate the first-divergence entry index
        const ea = [...A.entries()];
        const eb = [...B.entries()];
        for (let i = 0; i < ea.length; i++) {
          const [ka, va] = ea[i] as [unknown, unknown];
          const [kb, vb] = eb[i] as [unknown, unknown];
          if (canonical(ka) !== canonical(kb)) {
            log.warn(
              `[diff-map-order] ${path}: first divergence at entry ${i}: ` +
                `key ${JSON.stringify(String(ka).slice(0, 24))} vs ${JSON.stringify(String(kb).slice(0, 24))} (order-sensitive mode)`,
            );
            return false;
          }
          if (!recurse(va, vb, `${path}[${i}]`)) return false;
        }
        return true;
      },
    };
    ctx.registerDiffRule(rule);
  },
};

export default m;
