import type { Codec, Module } from '../../types.js';

/** Collections this deep are handed to codec-collections-nested / serializer budgets. */
const SCAN_LIMIT = 4096;

/** Only primitive-keyed, non-nested Maps take this codec. */
function isPlainKeyedMap(value: unknown): value is Map<unknown, unknown> {
  if (!(value instanceof Map)) return false;
  let scanned = 0;
  for (const [k, v] of value) {
    if (scanned++ > SCAN_LIMIT) break;
    if (k instanceof Map || k instanceof Set || v instanceof Map || v instanceof Set) return false;
    if (typeof k === 'object' && k !== null) return false;
    if (typeof k === 'function') return false;
  }
  return true;
}

function orderFingerprint(keyOrder: unknown[]): string {
  let h = 0x811c9dc5;
  const s = JSON.stringify(keyOrder) ?? '[]';
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

const m: Module = {
  id: 'codec-map-key-order',
  name: 'Map Key Order Codec',
  category: 'codecs',
  description: 'Makes Map insertion order a first-class recorded field (keyOrder plus a fingerprint) so order-insensitive comparisons can still detect ordering drift between record and replay.',
  keywords: ['map', 'key-order', 'insertion-order', 'codec'],
  features: [
    { id: 'codec-map-key-order:key-order-capture', name: 'Key order capture', description: 'Insertion order is recorded as an explicit keyOrder array alongside the entries, independent of how entries happen to be laid out.', kind: 'codec' },
    { id: 'codec-map-key-order:order-fingerprint', name: 'Order fingerprint', description: 'An FNV-1a hash over the ordered key list gives diffs a single stable scalar to compare even when the whole ignoreKeyOrder profile is active.', kind: 'codec' },
    { id: 'codec-map-key-order:empty-map', name: 'Empty map', description: 'Zero-entry Maps encode as { size: 0, keyOrder: [] } and revive as truly empty Maps, distinguishing them from missing values.', kind: 'codec' },
    { id: 'codec-map-key-order:single-key-fast-path', name: 'Single-key fast path', description: 'One-entry Maps use a compact single-entry form without the duplicated keyOrder field, since a singleton has only one possible order.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-map-key-order',
      name: 'Map Key Order Codec',
      detect(value: unknown): boolean {
        return isPlainKeyedMap(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const map = value as Map<unknown, unknown>;
        if (map.size === 0) {
          return { kind: 'map', size: 0, keyOrder: [] as unknown[], entries: [] as unknown[] };
        }
        if (map.size === 1) {
          let first: [unknown, unknown] = [undefined, undefined];
          for (const entry of map) { first = entry; break; }
          return { kind: 'map1', entry: [encodeValue(first[0]), encodeValue(first[1])] };
        }
        const keyOrder: unknown[] = [];
        const entries: Array<[unknown, unknown]> = [];
        for (const [k, v] of map) {
          keyOrder.push(encodeValue(k));
          entries.push([encodeValue(k), encodeValue(v)]);
        }
        return {
          kind: 'map',
          size: map.size,
          keyOrder,
          entries,
          fingerprint: orderFingerprint(keyOrder),
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; entry?: unknown; entries?: unknown };
        if (d === null || typeof d !== 'object') return { $unknownCodecPayload: data };
        if (d.kind === 'map1' && Array.isArray(d.entry)) {
          const row = d.entry as unknown[];
          if (row.length !== 2) return { $unknownCodecPayload: data };
          return new Map<unknown, unknown>([[decodeValue(row[0]), decodeValue(row[1])]]);
        }
        if (d.kind === 'map' && Array.isArray(d.entries)) {
          const map = new Map<unknown, unknown>();
          for (const row of d.entries as unknown[]) {
            if (!Array.isArray(row) || row.length !== 2) continue;
            map.set(decodeValue(row[0]), decodeValue(row[1]));
          }
          return map;
        }
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
