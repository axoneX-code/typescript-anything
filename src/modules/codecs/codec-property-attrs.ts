import type { Codec, Module } from '../../types.js';

function isOwnable(value: unknown): value is object {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (value instanceof Date || value instanceof RegExp || value instanceof Map || value instanceof Set) return false;
  if (value instanceof Error || value instanceof WeakMap || value instanceof WeakSet || value instanceof WeakRef) return false;
  if (typeof Promise !== 'undefined' && value instanceof Promise) return false;
  if (typeof ArrayBuffer !== 'undefined' && (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)) return false;
  if (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer) return false;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return false;
  if (typeof URL !== 'undefined' && (value instanceof URL || value instanceof URLSearchParams)) return false;
  if (typeof Intl !== 'undefined' && typeof Intl.Locale !== 'undefined' && value instanceof Intl.Locale) return false;
  if (Object.prototype.toString.call(value) === '[object Arguments]') return false;
  return true;
}

/** Does this object carry descriptor information a plain value-scan would lose? */
function hasInterestingDescriptors(target: object): boolean {
  if (Object.getOwnPropertySymbols(target).length > 0) return true;
  if (!Object.isExtensible(target)) return true; // frozen / sealed / prevented
  for (const key of Object.getOwnPropertyNames(target)) {
    const desc = Object.getOwnPropertyDescriptor(target, key);
    if (!desc) continue;
    if (typeof desc.get === 'function' || typeof desc.set === 'function') return true;
    if (desc.enumerable !== true || desc.writable !== true || desc.configurable !== true) return true;
  }
  return false;
}

const m: Module = {
  id: 'codec-property-attrs',
  name: 'Property Descriptor Codec',
  category: 'codecs',
  description: 'Records full property-descriptor metadata (enumerable/writable/configurable flags, accessors, symbol keys, frozen state) for objects where a plain value scan would lose shape information.',
  keywords: ['descriptors', 'accessors', 'symbol-keys', 'frozen', 'codec'],
  features: [
    { id: 'codec-property-attrs:descriptor-flags', name: 'Descriptor flags', description: 'enumerable/writable/configurable are recorded per own property and re-applied with defineProperty on revival.', kind: 'codec' },
    { id: 'codec-property-attrs:accessor-marking', name: 'Accessor marking', description: 'Getter/setter properties are marked as accessors and their functions encoded as metadata — getters are never invoked during recording.', kind: 'codec' },
    { id: 'codec-property-attrs:symbol-keys', name: 'Symbol keys', description: 'Object.getOwnPropertySymbols keys are captured (the symbol itself goes through the nested symbol codec) and re-installed as symbol-keyed properties.', kind: 'codec' },
    { id: 'codec-property-attrs:frozen-detect', name: 'Frozen detection', description: 'Frozen/sealed/non-extensible states are recorded and re-applied (freeze/seal) so tamper-proof objects replay with the same integrity level.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-property-attrs',
      name: 'Property Descriptor Codec',
      detect(value: unknown): boolean {
        return isOwnable(value) && hasInterestingDescriptors(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const target = value as object;
        const entries: unknown[] = [];
        const keys: Array<string | symbol> = [
          ...Object.getOwnPropertyNames(target),
          ...Object.getOwnPropertySymbols(target),
        ];
        for (const key of keys) {
          const desc = Object.getOwnPropertyDescriptor(target, key);
          if (!desc) continue;
          const entry: Record<string, unknown> = {
            key: typeof key === 'string' ? key : { sym: encodeValue(key) },
            enumerable: desc.enumerable === true,
            writable: desc.writable === true,
            configurable: desc.configurable === true,
          };
          if (typeof desc.get === 'function' || typeof desc.set === 'function') {
            entry.accessor = true;
            if (typeof desc.get === 'function') entry.get = encodeValue(desc.get);
            if (typeof desc.set === 'function') entry.set = encodeValue(desc.set);
          } else {
            entry.value = encodeValue(desc.value);
          }
          entries.push(entry);
        }
        return {
          kind: 'descriptors',
          frozen: Object.isFrozen(target),
          sealed: Object.isSealed(target),
          extensible: Object.isExtensible(target),
          entries,
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; frozen?: boolean; sealed?: boolean; extensible?: boolean; entries?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'descriptors' || !Array.isArray(d.entries)) {
          return { $unknownCodecPayload: data };
        }
        const out: Record<PropertyKey, unknown> = {};
        for (const raw of d.entries as unknown[]) {
          if (raw === null || typeof raw !== 'object') continue;
          const e = raw as { key?: unknown; enumerable?: boolean; writable?: boolean; configurable?: boolean; accessor?: boolean; get?: unknown; set?: unknown; value?: unknown };
          let key: string | symbol | undefined;
          if (typeof e.key === 'string') key = e.key;
          else if (e.key !== null && typeof e.key === 'object') {
            const sym = decodeValue((e.key as { sym?: unknown }).sym);
            if (typeof sym === 'symbol') key = sym;
          }
          if (key === undefined) continue;
          const desc: PropertyDescriptor = {
            enumerable: e.enumerable === true,
            configurable: e.configurable === true,
          };
          if (e.accessor === true) {
            const revivedGet = e.get !== undefined ? decodeValue(e.get) : undefined;
            const revivedSet = e.set !== undefined ? decodeValue(e.set) : undefined;
            if (typeof revivedGet === 'function') desc.get = revivedGet as () => unknown;
            if (typeof revivedSet === 'function') desc.set = revivedSet as (v: unknown) => void;
          } else {
            desc.writable = e.writable === true;
            desc.value = decodeValue(e.value);
          }
          Object.defineProperty(out, key, desc);
        }
        if (d.frozen === true) Object.freeze(out);
        else if (d.sealed === true) Object.seal(out);
        return out;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
