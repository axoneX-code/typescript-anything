import { sha256Hex } from './util.js';

/**
 * Canonical JSON: a deterministic, order-insensitive string form of any
 * value that already survived the lossless codecs. Used for map keys,
 * set membership, merkle roots and stable artifact hashing.
 */

export interface CanonicalOptions {
  sortKeys?: boolean;
}

export function canonicalString(value: unknown, opts: CanonicalOptions = {}, seen = new Set<unknown>()): string {
  const sortKeys = opts.sortKeys !== false;
  const enc = (v: unknown): string => {
    if (v === null) return 'null';
    if (v === undefined) return 'undefined';
    const t = typeof v;
    if (t === 'string') return JSON.stringify(v);
    if (t === 'boolean') return v ? 'true' : 'false';
    if (t === 'number') {
      if (Number.isNaN(v)) return 'NaN';
      if (Object.is(v, -0)) return '-0';
      if (v === Infinity) return 'Infinity';
      if (v === -Infinity) return '-Infinity';
      return String(v);
    }
    if (t === 'bigint') return `${v}n`;
    if (typeof v === 'symbol') return `symbol(${v.description ?? ''})`;
    if (typeof v === 'function') return `fn(${v.name || 'anonymous'})`;
    if (Array.isArray(v)) {
      if (seen.has(v)) return '$cycle';
      seen.add(v);
      const body = v.map((e) => enc(e)).join(',');
      seen.delete(v);
      return `[${body}]`;
    }
    if (v instanceof Map) {
      if (seen.has(v)) return '$cycle';
      seen.add(v);
      const body = [...v.entries()].map(([k, val]) => `${enc(k)}:${enc(val)}`).join(',');
      seen.delete(v);
      return `Map{${body}}`;
    }
    if (v instanceof Set) {
      if (seen.has(v)) return '$cycle';
      seen.add(v);
      const body = [...v.values()].map((e) => enc(e)).join(',');
      seen.delete(v);
      return `Set{${body}}`;
    }
    if (v instanceof Date) return `Date(${v.toISOString()})`;
    if (v instanceof RegExp) return `RegExp(${v.source}|${v.flags})`;
    const obj = v as Record<string, unknown>;
    if (typeof obj.$codec === 'string') return `Codec(${obj.$codec}:${enc(obj.v)})`;
    if (seen.has(v)) return '$cycle';
    seen.add(v);
    const keys = sortKeys ? Object.keys(obj).sort() : Object.keys(obj);
    const body = keys.map((k) => `${JSON.stringify(k)}:${enc(obj[k])}`).join(',');
    seen.delete(v);
    return `{${body}}`;
  };
  return enc(value);
}

/** Hash chain over an ordered list — tamper evidence for recorded cases. */
export function merkleRoot(items: unknown[]): string {
  let acc = 'typescript-anything:merkle:v1';
  for (const item of items) {
    acc = sha256Hex(acc + '\n' + canonicalString(item));
  }
  return sha256Hex(acc);
}
