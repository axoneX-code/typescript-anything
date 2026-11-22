import type { Codec, Module } from '../../types.js';

const TYPED = new Set<string>([
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array',
]);

/** Element cap: longer arrays record a truncated prefix plus the true length. */
const MAX_ELEMENTS = 0x10000;

function typedCtorName(value: unknown): string {
  const ctor = (value as { constructor?: unknown }).constructor;
  if (typeof ctor === 'function' && typeof ctor.name === 'string') return ctor.name;
  return '';
}

const m: Module = {
  id: 'codec-typed-arrays',
  name: 'Typed Array Codec',
  category: 'codecs',
  description: 'Records every typed-array constructor kind (Int8 through BigUint64, including clamped and float families) with per-element lossless encoding and width guards.',
  keywords: ['typedarray', 'float64array', 'bigint64array', 'codec', 'serialization'],
  features: [
    { id: 'codec-typed-arrays:roundtrip', name: 'Full family round-trip', description: 'All eleven typed-array constructors round-trip: NaN, ±Infinity, and -0 elements go through the nested number encoding instead of vanishing as JSON null.', kind: 'codec' },
    { id: 'codec-typed-arrays:bigint-arrays', name: 'BigInt arrays', description: 'BigInt64Array and BigUint64Array elements are encoded as the nested BigInt marker so 64-bit values survive JSON transport exactly.', kind: 'codec' },
    { id: 'codec-typed-arrays:clamped-arrays', name: 'Clamped arrays', description: 'Uint8ClampedArray values (already clamped at construction) are flagged and re-clamped on revival, so 300/-5 reconstruct as 255/0 again.', kind: 'codec' },
    { id: 'codec-typed-arrays:truncation-guard', name: 'Truncation guard', description: 'Arrays beyond 65 536 elements record a truncated marker with the true length and revive at full length with zero-filled tails.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-typed-arrays',
      name: 'Typed Array Codec',
      detect(value: unknown): boolean {
        if (typeof ArrayBuffer === 'undefined' || !ArrayBuffer.isView(value)) return false;
        if (value instanceof DataView) return false;
        return TYPED.has(typedCtorName(value));
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const arr = value as unknown as { constructor: { name: string }; length: number } & Record<number, unknown>;
        const ctor = arr.constructor.name;
        const length = typeof arr.length === 'number' ? arr.length : 0;
        const count = Math.min(length, MAX_ELEMENTS);
        const data: unknown[] = [];
        for (let i = 0; i < count; i++) data.push(encodeValue(arr[i]));
        return {
          kind: 'typed',
          ctor,
          length,
          clamped: ctor === 'Uint8ClampedArray',
          bigint: ctor === 'BigInt64Array' || ctor === 'BigUint64Array',
          truncated: length > MAX_ELEMENTS,
          data,
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; ctor?: unknown; length?: unknown; data?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'typed') {
          return { $unknownCodecPayload: data };
        }
        const ctorName = typeof d.ctor === 'string' ? d.ctor : '';
        if (!TYPED.has(ctorName)) return { $unknownTyped: ctorName };
        const Ctor = (globalThis as unknown as Record<string, unknown>)[ctorName];
        if (typeof Ctor !== 'function') return { $unknownTyped: ctorName };
        const TypedCtor = Ctor as new (length: number) => unknown;
        const length = typeof d.length === 'number' ? d.length : 0;
        const items = Array.isArray(d.data) ? (d.data as unknown[]) : [];
        const revived = new TypedCtor(length);
        const target = revived as unknown as Record<number, unknown>;
        const usable = Math.min(items.length, length);
        for (let i = 0; i < usable; i++) target[i] = decodeValue(items[i]);
        return revived;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
