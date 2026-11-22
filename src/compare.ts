import type { DiffRule } from './types.js';
import { canonicalString } from './canonical.js';

/**
 * The byte-level-equivalent comparator behind `ta diff`.
 *
 * Plugin diff rules run first (first-match-wins) so modules can refine
 * semantics (e.g. treat Date timestamps within 1ms as equal). The engine
 * then applies the core semantics: float relative epsilon, NaN/-0 policy,
 * unicode normalization, order-insensitive Map/Set, structural recursion
 * with cycle tolerance, and typed-array byte comparison.
 */

export interface CompareOptions {
  floatRelEps: number;
  unicodeNormalization: 'none' | 'NFC' | 'NFD' | 'NFKC' | 'NFKD';
  ignoreKeyOrder: boolean;
  setOrderInsensitive: boolean;
  minusZeroStrict: boolean;
  nanEquals: boolean;
}

export interface CompareOutcome {
  equal: boolean;
  path: string;
  reason?: string;
}

export function deepCompare(a: unknown, b: unknown, rules: readonly DiffRule[], opts: CompareOptions): CompareOutcome {
  const seen = new Map<object, Set<object>>();
  const outcome = eq(a, b, '$', rules, opts, seen);
  return outcome;
}

function eq(
  a: unknown,
  b: unknown,
  path: string,
  rules: readonly DiffRule[],
  opts: CompareOptions,
  seen: Map<object, Set<object>>,
): CompareOutcome {
  // 1. plugin rules (first-match-wins)
  for (const rule of rules) {
    let applies = false;
    try { applies = rule.applies(a, b, path); } catch { applies = false; }
    if (!applies) continue;
    let ok = false;
    try {
      ok = rule.compare(a, b, path, (x, y, p) => eq(x, y, p, rules, opts, seen).equal);
    } catch { ok = false; }
    if (!ok) return { equal: false, path, reason: `failed diff rule '${rule.id}'` };
    return { equal: true, path };
  }
  // 2. NaN policy (must precede Object.is — Object.is(NaN, NaN) is true)
  if (typeof a === 'number' && typeof b === 'number' && Number.isNaN(a) && Number.isNaN(b)) {
    if (opts.nanEquals) return { equal: true, path };
    return { equal: false, path, reason: 'NaN !== NaN in exact mode' };
  }
  // 3. identical fast path
  if (Object.is(a, b)) return { equal: true, path };
  // 4. typed comparison
  if (a === null || b === null || a === undefined || b === undefined) {
    return { equal: false, path, reason: `${label(a)} vs ${label(b)}` };
  }
  if (typeof a !== typeof b) return { equal: false, path, reason: `type ${typeof a} vs ${typeof b}` };

  switch (typeof a) {
    case 'number': {
      const bNum = b as number;
      if (opts.minusZeroStrict && Object.is(a, -0) !== Object.is(bNum, -0)) {
        return { equal: false, path, reason: `-0 vs +0` };
      }
      const eps = opts.floatRelEps;
      if (eps > 0 && Math.abs(a - bNum) <= eps * Math.max(Math.abs(a), Math.abs(bNum), 1e-300)) {
        return { equal: true, path };
      }
      return { equal: false, path, reason: `number ${a} vs ${bNum} (relEps ${eps})` };
    }
    case 'string': {
      const bStr = b as string;
      const na = norm(a, opts.unicodeNormalization);
      const nb = norm(bStr, opts.unicodeNormalization);
      if (na === nb) return { equal: true, path };
      return { equal: false, path, reason: `string ${preview(na)} vs ${preview(nb)}${na !== a || nb !== b ? ' (normalized)' : ''}` };
    }
    case 'bigint':
      return a === b ? { equal: true, path } : { equal: false, path, reason: `bigint ${a}n vs ${b}n` };
    case 'symbol': {
      const bSym = b as symbol;
      return a.description === bSym.description
        ? { equal: true, path }
        : { equal: false, path, reason: `symbol ${String(a)} vs ${String(bSym)}` };
    }
    case 'function': {
      const fa = a as { name?: string; length?: number };
      const fb = b as { name?: string; length?: number };
      if (fa.name === fb.name && fa.length === fb.length) return { equal: true, path };
      return { equal: false, path, reason: `function ${fa.name || 'anonymous'} vs ${fb.name || 'anonymous'}` };
    }
  }

  // reference types
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
    return { equal: false, path, reason: `${label(a)} vs ${label(b)}` };
  }
  const aObj = a as object;
  const bObj = b as object;
  let aSeen = seen.get(aObj);
  if (!aSeen) { aSeen = new Set(); seen.set(aObj, aSeen); }
  if (aSeen.has(bObj)) return { equal: true, path }; // cycle: assume structural equality on the way up
  aSeen.add(bObj);
  const guard = (res: CompareOutcome): CompareOutcome => { aSeen!.delete(bObj); return res; };

  if (a instanceof Date && b instanceof Date) {
    const ta = a.getTime(); const tb = b.getTime();
    if (Number.isNaN(ta) && Number.isNaN(tb)) return guard({ equal: opts.nanEquals, path });
    return guard(ta === tb ? { equal: true, path } : { equal: false, path, reason: `date ${a.toISOString()} vs ${b.toISOString()}` });
  }
  if (a instanceof RegExp && b instanceof RegExp) {
    return guard(a.source === b.source && a.flags === b.flags
      ? { equal: true, path }
      : { equal: false, path, reason: `regexp /${a.source}/${a.flags} vs /${b.source}/${b.flags}` });
  }
  if (a instanceof Set && b instanceof Set) {
    if (opts.setOrderInsensitive) {
      const countA = multiset(a, opts);
      const countB = multiset(b, opts);
      if (countA.size !== countB.size) return guard({ equal: false, path, reason: `set cardinality ${a.size} vs ${b.size}` });
      for (const [k, n] of countA) {
        const m = countB.get(k);
        if (m !== n) return guard({ equal: false, path, reason: `set differs at key ${k.slice(0, 40)}` });
      }
      return guard({ equal: true, path });
    }
    // order-sensitive
    const ai = a.values(); const bi = b.values();
    let i = 0;
    for (; ; i++) {
      const x = ai.next(); const y = bi.next();
      if (x.done && y.done) return guard({ equal: true, path });
      if (x.done !== y.done) return guard({ equal: false, path, reason: `set length differs at index ${i}` });
      const res = eq(x.value, y.value, `${path}[${i}]`, rules, opts, seen);
      if (!res.equal) return guard(res);
    }
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return guard({ equal: false, path, reason: `map size ${a.size} vs ${b.size}` });
    if (opts.setOrderInsensitive) {
      const entriesA = [...a.entries()];
      const entriesB = [...b.entries()];
      const keyOf = (e: [unknown, unknown]): string => canonicalString([e[0], e[1]], { sortKeys: true });
      // compare as multiset of [k,v] pairs (key order irrelevant)
      const mA = new Map<string, number>();
      for (const e of entriesA) mA.set(keyOf(e), (mA.get(keyOf(e)) ?? 0) + 1);
      const mB = new Map<string, number>();
      for (const e of entriesB) mB.set(keyOf(e), (mB.get(keyOf(e)) ?? 0) + 1);
      if (mA.size === mB.size && [...mA].every(([k, n]) => mB.get(k) === n)) return guard({ equal: true, path });
      return guard({ equal: false, path, reason: 'map contents differ (order-insensitive)' });
    }
    let i = 0;
    for (const [k, v] of a) {
      if (!b.has(k)) return guard({ equal: false, path, reason: `map key missing: ${preview(String(k))}` });
      const res = eq(v, b.get(k), `${path}['${String(k).slice(0, 24)}']`, rules, opts, seen);
      if (!res.equal) return guard(res);
      i++;
    }
    return guard({ equal: true, path });
  }
  // typed arrays / buffers
  if (ArrayBuffer.isView(a) && ArrayBuffer.isView(b)) {
    const va = a as unknown as Float64Array;
    const vb = b as unknown as Float64Array;
    if ((a as unknown as { length: number }).length !== (b as unknown as { length: number }).length) {
      return guard({ equal: false, path, reason: 'typed array length differs' });
    }
    const isFloat = a.constructor.name === 'Float32Array' || a.constructor.name === 'Float64Array';
    for (let i = 0; i < (a as unknown as { length: number }).length; i++) {
      const x = va[i] as unknown; const y = vb[i] as unknown;
      if (isFloat && typeof x === 'number' && typeof y === 'number') {
        if (Number.isNaN(x) && Number.isNaN(y)) continue;
        if (Math.abs(x - y) <= opts.floatRelEps * Math.max(Math.abs(x), Math.abs(y), 1e-300)) continue;
        return guard({ equal: false, path: `${path}[${i}]`, reason: `typed element ${i}: ${x} vs ${y}` });
      }
      if (x !== y) return guard({ equal: false, path: `${path}[${i}]`, reason: `typed element ${i} differs` });
    }
    return guard({ equal: true, path });
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return guard({ equal: false, path, reason: `array length ${a.length} vs ${b.length}` });
    for (let i = 0; i < a.length; i++) {
      const inA = i in a; const inB = i in b;
      if (inA !== inB) return guard({ equal: false, path: `${path}[${i}]`, reason: 'hole mismatch' });
      if (!inA) continue;
      const res = eq(a[i], b[i], `${path}[${i}]`, rules, opts, seen);
      if (!res.equal) return guard(res);
    }
    return guard({ equal: true, path });
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return guard({ equal: false, path, reason: 'array/object kind mismatch' });
  }
  if (a instanceof Error && b instanceof Error) {
    if (a.name !== b.name || a.message !== b.message) {
      return guard({ equal: false, path, reason: `error ${a.name}: "${a.message.slice(0, 80)}" vs ${b.name}: "${b.message.slice(0, 80)}"` });
    }
    return guard({ equal: true, path });
  }
  // plain objects
  const ka = Object.keys(a as Record<string, unknown>).sort();
  const kb = Object.keys(b as Record<string, unknown>).sort();
  if (ka.length !== kb.length) return guard({ equal: false, path, reason: `key count ${ka.length} vs ${kb.length} (${diffKeys(ka, kb)})` });
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) {
      return guard({ equal: false, path: `${path}['${k}']`, reason: 'missing key' });
    }
    const res = eq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}['${k}']`, rules, opts, seen);
    if (!res.equal) return guard(res);
  }
  return guard({ equal: true, path });
}

function multiset(s: Set<unknown>, opts: CompareOptions): Map<string, number> {
  const m = new Map<string, number>();
  for (const v of s) {
    const key = typeof v === 'string' ? `s:${norm(v, opts.unicodeNormalization)}` : canonicalString(v);
    m.set(key, (m.get(key) ?? 0) + 1);
  }
  return m;
}

function norm(s: string, mode: CompareOptions['unicodeNormalization']): string {
  return mode === 'none' ? s : s.normalize(mode);
}

function label(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  return `${typeof v} ${preview(String(v))}`;
}

function preview(s: string): string {
  const t = s.length > 60 ? s.slice(0, 57) + '…' : s;
  return `"${t.replaceAll('\n', '\\n')}"`;
}

function diffKeys(a: string[], b: string[]): string {
  const sa = new Set(a); const sb = new Set(b);
  const onlyA = a.filter((k) => !sb.has(k)).slice(0, 4);
  const onlyB = b.filter((k) => !sa.has(k)).slice(0, 4);
  if (onlyA.length) return `only in a: ${onlyA.join(',')}`;
  if (onlyB.length) return `only in b: ${onlyB.join(',')}`;
  return '';
}
