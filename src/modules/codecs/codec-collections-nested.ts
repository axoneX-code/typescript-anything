import type { Codec, Module } from '../../types.js';

/** Entry cap: collections beyond this width record a truncated marker (the serializer still budgets depth). */
const MAX_ENTRIES = 10_000;
/** Scan cap while deciding whether a collection needs this codec. */
const SCAN_LIMIT = 4096;

function needsNestedEncoding(value: unknown): boolean {
  if (value instanceof Map) {
    let scanned = 0;
    for (const [k, v] of value) {
      if (scanned++ > SCAN_LIMIT) break;
      if (k instanceof Map || k instanceof Set || v instanceof Map || v instanceof Set) return true;
      if (typeof k === 'object' && k !== null) return true; // object keys
      if (typeof k === 'function') return true;             // callable keys
    }
    return false;
  }
  if (value instanceof Set) {
    let scanned = 0;
    for (const v of value) {
      if (scanned++ > SCAN_LIMIT) break;
      if (v instanceof Map || v instanceof Set) return true; // nested collection members
    }
    return false;
  }
  return false;
}

const m: Module = {
  id: 'codec-collections-nested',
  name: 'Nested Collections Codec',
  category: 'codecs',
  description: 'Encodes Maps and Sets that contain other collections or non-primitive keys, proving the nested encodeValue callback round-trips arbitrarily deep collection structures.',
  keywords: ['map', 'set', 'nested', 'object-keys', 'codec'],
  features: [
    { id: 'codec-collections-nested:nested-collections', name: 'Nested collections', description: 'Map-in-Map, Set-in-Map, and Map-in-Set structures recurse through the encodeValue callback so every level is recorded losslessly.', kind: 'codec' },
    { id: 'codec-collections-nested:object-keys-map', name: 'Object keys in Map', description: 'Maps keyed by objects, arrays, or functions encode the key itself with encodeValue, keeping key identity in the recorded form.', kind: 'codec' },
    { id: 'codec-collections-nested:mixed-entries', name: 'Mixed entries', description: 'Entries mixing primitives, objects, and collections in both key and value positions are recorded as explicit [key, value] pairs.', kind: 'codec' },
    { id: 'codec-collections-nested:depth-limits', name: 'Depth and width limits', description: 'Entry width is capped with an explicit truncated marker, and depth is delegated to the serializer budgets that flow through encodeValue.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-collections-nested',
      name: 'Nested Collections Codec',
      detect(value: unknown): boolean {
        return needsNestedEncoding(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        if (value instanceof Set) {
          const items: unknown[] = [];
          let count = 0;
          for (const v of value) {
            if (count >= MAX_ENTRIES) break;
            items.push(encodeValue(v));
            count++;
          }
          return {
            kind: 'Set',
            size: value.size,
            entries: items,
            truncated: value.size > MAX_ENTRIES,
          };
        }
        const map = value as Map<unknown, unknown>;
        const rows: Array<[unknown, unknown]> = [];
        let count = 0;
        for (const [k, v] of map) {
          if (count >= MAX_ENTRIES) break;
          rows.push([encodeValue(k), encodeValue(v)]);
          count++;
        }
        return {
          kind: 'Map',
          size: map.size,
          entries: rows,
          truncated: map.size > MAX_ENTRIES,
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; size?: unknown; entries?: unknown; truncated?: boolean };
        if (d === null || typeof d !== 'object' || !Array.isArray(d.entries)) {
          return { $unknownCodecPayload: data };
        }
        const entries = d.entries as unknown[];
        if (d.kind === 'Set') {
          const set = new Set<unknown>();
          for (const row of entries) set.add(decodeValue(row));
          return set;
        }
        if (d.kind === 'Map') {
          const map = new Map<unknown, unknown>();
          for (const row of entries) {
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
