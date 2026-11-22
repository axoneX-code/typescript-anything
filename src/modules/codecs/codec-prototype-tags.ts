import type { Codec, Module } from '../../types.js';

const BUILTIN_NAMES = new Set<string>([
  'Object', 'Array', 'Date', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef',
  'Error', 'TypeError', 'RangeError', 'EvalError', 'SyntaxError', 'ReferenceError',
  'URIError', 'AggregateError', 'Promise', 'Proxy', 'File', 'Blob', 'URL',
  'URLSearchParams', 'DataView', 'ArrayBuffer', 'SharedArrayBuffer',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'Intl.Locale',
]);

/** Objects with a custom prototype whose data lives in plain own properties. */
function isTaggable(value: unknown): boolean {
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
  const proto = Object.getPrototypeOf(value);
  if (proto === null || proto === Object.prototype) return false; // plain objects: core path
  const ctor = (proto as { constructor?: unknown }).constructor;
  if (typeof ctor !== 'function') return false;
  if (BUILTIN_NAMES.has(ctor.name || '')) return false; // builtin containers own their slots
  try {
    if (String(ctor).includes('#')) return false; // codec-class-private owns #private-carrying classes
  } catch {
    return false;
  }
  return true;
}

const m: Module = {
  id: 'codec-prototype-tags',
  name: 'Prototype Tag Codec',
  category: 'codecs',
  description: 'Walks the prototype chain of custom-prototype objects up to three hops, records constructor names as tags, and revives a plain object carrying those tags.',
  keywords: ['prototype', 'chain', 'constructor', 'codec', 'serialization'],
  features: [
    { id: 'codec-prototype-tags:proto-tags', name: 'Proto tags', description: 'Constructor names along the chain (e.g. Foo → Object) are recorded so diffs can see class lineage even though identity is not restorable.', kind: 'codec' },
    { id: 'codec-prototype-tags:three-hops', name: 'Three-hop walk', description: 'The walk is capped at three getPrototypeOf hops; deeper chains record a truncatedChain marker instead of looping or throwing.', kind: 'codec' },
    { id: 'codec-prototype-tags:builtin-chain', name: 'Builtin chain nodes', description: 'Builtin terminal nodes (Object, Array-style prototypes, null) are recorded as ordinary tags whenever the walk reaches them, keeping builtin lineage visible.', kind: 'codec' },
    { id: 'codec-prototype-tags:revive-plain', name: 'Plain revival', description: 'Decoding yields a plain object with the recorded own properties plus a non-enumerable $protoTags list — honestly documented as shape-only restoration.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-prototype-tags',
      name: 'Prototype Tag Codec',
      detect(value: unknown): boolean {
        return isTaggable(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const obj = value as Record<string, unknown>;
        const tags: Array<string | null> = [];
        let hop: unknown = obj;
        let truncatedChain = false;
        for (let i = 0; i < 3; i++) {
          hop = Object.getPrototypeOf(hop);
          if (hop === null) { tags.push(null); break; }
          const c = (hop as { constructor?: unknown }).constructor;
          tags.push(typeof c === 'function' ? (c.name || 'anonymous') : null);
          if (i === 2 && Object.getPrototypeOf(hop) !== null) truncatedChain = true;
        }
        const ownProps: Record<string, unknown> = {};
        for (const key of Object.keys(obj)) {
          try {
            ownProps[key] = encodeValue(obj[key]);
          } catch {
            ownProps[key] = { $getterThrew: true };
          }
        }
        return { kind: 'proto', tags, truncatedChain, ownProps };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; tags?: unknown; truncatedChain?: boolean; ownProps?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'proto') {
          return { $unknownCodecPayload: data };
        }
        const revived: Record<string, unknown> = {};
        const ownProps = (d.ownProps ?? {}) as Record<string, unknown>;
        for (const [k, v] of Object.entries(ownProps)) revived[k] = decodeValue(v);
        Object.defineProperty(revived, '$protoTags', {
          value: Array.isArray(d.tags) ? d.tags : [],
          enumerable: false,
          writable: true,
          configurable: true,
        });
        return revived;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
