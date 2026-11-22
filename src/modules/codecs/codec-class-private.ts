import type { Codec, Module } from '../../types.js';

/** Constructors whose instances are owned by other codecs or the core serializer. */
const BUILTIN_CTORS = new Set<string>([
  'Object', 'Array', 'Date', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef',
  'Error', 'TypeError', 'RangeError', 'EvalError', 'SyntaxError', 'ReferenceError',
  'URIError', 'AggregateError', 'Promise', 'Proxy', 'File', 'Blob', 'URL',
  'URLSearchParams', 'DataView', 'ArrayBuffer', 'SharedArrayBuffer',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'Intl.Locale',
]);

/** Remove comments and quoted literals so `#name` hits inside strings do not count. */
function stripLiterals(src: string): string {
  return src
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

function privateNamesOf(ctorSource: string): string[] {
  const names = new Set<string>();
  const cleaned = stripLiterals(ctorSource);
  const re = /#([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(cleaned)) !== null) names.add(match[1] as string);
  return [...names];
}

function safeSource(ctor: unknown): string | null {
  if (typeof ctor !== 'function') return null;
  try {
    const src = String(ctor);
    return src.includes('#') ? src : null; // only class sources with # tokens matter
  } catch {
    return null;
  }
}

function isPrivateCarryingInstance(value: unknown): boolean {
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
  if (proto === null || proto === Object.prototype) return false;
  const ctor = (proto as { constructor?: unknown }).constructor;
  if (typeof ctor !== 'function') return false;
  const name = ctor.name || '';
  if (BUILTIN_CTORS.has(name)) return false;
  return safeSource(ctor) !== null && privateNamesOf(safeSource(ctor) as string).length > 0;
}

const m: Module = {
  id: 'codec-class-private',
  name: 'Class Private Fields Codec',
  category: 'codecs',
  description: 'Records class instances that declare #private elements: constructor name, private element names parsed from the class source, public own properties, and static properties.',
  keywords: ['class', 'private-fields', 'static', 'codec', 'serialization'],
  features: [
    { id: 'codec-class-private:class-metadata', name: 'Class metadata', description: 'Constructor name, prototype tags (three hops), and private element presence are recorded alongside the public own-property payload.', kind: 'codec' },
    { id: 'codec-class-private:private-count', name: 'Private count', description: 'Private #names are invisible to reflection, so they are recovered best-effort from the constructor source (quotes/comments stripped) and the count is recorded.', kind: 'codec' },
    { id: 'codec-class-private:static-props', name: 'Static properties', description: 'Own static properties of the constructor are read defensively (throwing getters recorded instead of crashing) and encoded with the instance.', kind: 'codec' },
    { id: 'codec-class-private:ctor-name', name: 'Constructor name', description: 'The instance constructor name (including anonymous-class fallbacks) is captured so diffs can label class instances by their class.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-class-private',
      name: 'Class Private Fields Codec',
      detect(value: unknown): boolean {
        return isPrivateCarryingInstance(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const obj = value as Record<string, unknown>;
        const proto = Object.getPrototypeOf(obj) as { constructor?: unknown };
        const ctor = typeof proto.constructor === 'function' ? proto.constructor as Function : undefined;
        const ctorName = ctor ? (ctor.name || 'anonymous') : 'unknown';
        const ownProps: Record<string, unknown> = {};
        for (const key of Object.keys(obj)) {
          try {
            ownProps[key] = encodeValue(obj[key]);
          } catch {
            ownProps[key] = { $getterThrew: true }; // property access errors are recorded, not fatal
          }
        }
        const statics: Record<string, unknown> = {};
        if (ctor) {
          for (const key of Object.keys(ctor)) {
            try {
              statics[key] = encodeValue((ctor as unknown as Record<string, unknown>)[key]);
            } catch {
              statics[key] = { $getterThrew: true };
            }
          }
        }
        const src = safeSource(ctor);
        const privateNames = src !== null ? privateNamesOf(src) : [];
        const protoTags: Array<string | null> = [];
        let hop: unknown = obj;
        for (let i = 0; i < 3; i++) {
          hop = Object.getPrototypeOf(hop);
          if (hop === null) { protoTags.push(null); break; }
          const c = (hop as { constructor?: unknown }).constructor;
          protoTags.push(typeof c === 'function' ? (c.name || 'anonymous') : null);
        }
        return {
          kind: 'class',
          ctorName,
          privateNames,
          privateCount: privateNames.length,
          privateOpaque: privateNames.length === 0,
          protoTags,
          ownProps,
          statics,
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as {
          kind?: string; ctorName?: unknown; privateNames?: unknown; privateCount?: unknown;
          privateOpaque?: boolean; protoTags?: unknown; ownProps?: unknown; statics?: unknown;
        };
        if (d === null || typeof d !== 'object' || d.kind !== 'class') {
          return { $unknownCodecPayload: data };
        }
        const revived: Record<string, unknown> = {};
        const ownProps = (d.ownProps ?? {}) as Record<string, unknown>;
        for (const [k, v] of Object.entries(ownProps)) revived[k] = decodeValue(v);
        const statics = (d.statics ?? {}) as Record<string, unknown>;
        const decodedStatics: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(statics)) decodedStatics[k] = decodeValue(v);
        Object.defineProperty(revived, '$classMeta', {
          value: {
            ctorName: d.ctorName,
            privateNames: Array.isArray(d.privateNames) ? d.privateNames : [],
            privateCount: d.privateCount,
            privateOpaque: d.privateOpaque === true,
            protoTags: Array.isArray(d.protoTags) ? d.protoTags : [],
            statics: decodedStatics,
          },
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
