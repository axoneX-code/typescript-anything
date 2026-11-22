import type { Codec, Serializer } from './types.js';

/**
 * The lossless serializer.
 *
 * Encoding rules (the "cases.jsonl wire format"):
 *  - Plugin codecs get first shot at every value and wrap as { $codec, v }.
 *  - Core sentinels handle: undefined, NaN/±Infinity/-0, BigInt, Date,
 *    RegExp, Map, Set, TypedArrays, ArrayBuffer, DataView, Symbol, holes,
 *    sparse arrays, functions/classes (opaque descriptors), and cycles
 *    ({ $ref: path }).
 *  - Plain objects/arrays recurse. Depth/width budgets insert $trunc markers.
 *  - A user object that itself owns `$codec` is wrapped in { $raw: ... } so
 *    the marker namespace stays collision-free.
 */

export interface SerializerOptions {
  maxDepth: number;
  maxWidth: number;
  maxString: number;
}

const TYPED_CTORS = new Set<string>([
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'BigInt64Array', 'BigUint64Array',
]);

interface Ctx {
  depth: number;
  path: string;
  seen: Map<unknown, string>;
}

export function createSerializer(pluginCodecs: readonly Codec[], opts: SerializerOptions): Serializer {
  const byId = new Map<string, Codec>();
  for (const c of pluginCodecs) {
    if (byId.has(c.id)) continue;
    byId.set(c.id, c);
  }

  const encode = (value: unknown): unknown => {
    const ctx: Ctx = { depth: 0, path: '$', seen: new Map() };
    return enc(value, ctx);
  };

  const enc = (value: unknown, ctx: Ctx): unknown => {
    if (value === null) return null;
    if (ctx.depth > opts.maxDepth) return { $trunc: 'maxDepth', at: ctx.path };
    // plugin codecs first
    for (const codec of pluginCodecs) {
      try {
        if (codec.detect(value)) {
          const inner = codec.encode(value, (v) => enc(v, { ...ctx, depth: ctx.depth + 1, path: ctx.path + '$' }));
          return { $codec: codec.id, v: inner };
        }
      } catch {
        // a codec that throws on a value simply does not apply; fall through
      }
    }
    if (value === undefined) return { $undefined: true };
    if (typeof value === 'string') {
      const s = value;
      if (s.length > opts.maxString) return { $trunc: 'maxString', at: ctx.path, len: s.length, head: s.slice(0, opts.maxString) };
      return s;
    }
    if (typeof value === 'number') {
      if (Number.isNaN(value)) return { $num: 'NaN' };
      if (Object.is(value, -0)) return { $num: '-0' };
      if (value === Infinity) return { $num: 'Infinity' };
      if (value === -Infinity) return { $num: '-Infinity' };
      return value;
    }
    if (typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return { $bigint: String(value) };
    if (typeof value === 'symbol') return { $symbol: value.description ?? '' };
    if (typeof value === 'function') {
      const fn = value as { name?: string; length?: number; prototype?: unknown };
      const isClass = typeof fn.prototype === 'object' && fn.prototype !== null && (fn.prototype as object).constructor === fn;
      return { $function: { name: fn.name || 'anonymous', length: fn.length ?? 0, isClass } };
    }
    // reference types below
    const prior = ctx.seen.get(value);
    if (prior !== undefined) return { $ref: prior };
    const child = { depth: ctx.depth + 1, path: ctx.path, seen: ctx.seen };
    const descend = (label: string): Ctx => {
      child.path = `${ctx.path}.${label}`;
      ctx.seen.set(value, child.path);
      return child;
    };
    if (value instanceof Date) return { $date: Number.isNaN(value.getTime()) ? 'invalid' : value.toISOString() };
    if (value instanceof RegExp) return { $regexp: { source: value.source, flags: value.flags, lastIndex: value.lastIndex } };
    if (value instanceof Error) {
      const c1 = descend('Error');
      return {
        $error: {
          name: value.name,
          message: value.message,
          stackFingerprint: stackFingerprint(value.stack ?? ''),
          cause: (value as { cause?: unknown }).cause === undefined ? undefined : enc((value as { cause?: unknown }).cause, { ...c1, path: `${c1.path}.cause` }),
        },
      };
    }
    if (value instanceof Map) {
      const c = descend('Map');
      const rows: Array<[unknown, unknown]> = [];
      let i = 0;
      for (const [k, v] of value) {
        if (i >= opts.maxWidth) { rows.push([null, { $trunc: 'maxWidth', at: i }]); break; }
        rows.push([enc(k, { ...c, path: `${c.path}[${i}].k` }), enc(v, { ...c, path: `${c.path}[${i}].v` })]);
        i++;
      }
      return { $map: rows };
    }
    if (value instanceof Set) {
      const c = descend('Set');
      const items: unknown[] = [];
      let i = 0;
      for (const v of value) {
        if (i >= opts.maxWidth) { items.push({ $trunc: 'maxWidth', at: i }); break; }
        items.push(enc(v, { ...c, path: `${c.path}[${i}]` }));
        i++;
      }
      return { $set: items };
    }
    if (ArrayBuffer.isView(value)) {
      const ctor = value.constructor.name;
      if (TYPED_CTORS.has(ctor) || ctor === 'DataView') {
        const c = descend(ctor);
        const arr = value as unknown as { length?: number; byteLength?: number; byteOffset?: number; buffer?: ArrayBuffer; [n: number]: unknown };
        const isBigInt = ctor === 'BigInt64Array' || ctor === 'BigUint64Array';
        const data: unknown[] = [];
        const len = typeof arr.length === 'number' ? arr.length : (arr.byteLength ?? 0);
        for (let i = 0; i < Math.min(len, opts.maxWidth); i++) data.push(isBigInt ? String(arr[i] as unknown) : arr[i]);
        if (len > opts.maxWidth) data.push({ $trunc: 'maxWidth', at: opts.maxWidth });
        if (ctor === 'DataView') {
          return { $view: { ctor, bytes: base64Bytes(value as unknown as DataView), offset: arr.byteOffset } };
        }
        return { $typed: { ctor, data } };
      }
    }
    if (typeof ArrayBuffer !== 'undefined' && value instanceof ArrayBuffer) {
      const c = descend('ArrayBuffer');
      return { $buffer: { bytes: base64Bytes(new DataView(value)), truncated: value.byteLength > opts.maxString } };
    }
    if (Array.isArray(value)) {
      const c = descend('arr');
      const items: unknown[] = [];
      const hasHole = (() => {
        for (let i = 0; i < value.length; i++) if (!(i in value)) return true;
        return false;
      })();
      for (let i = 0; i < Math.min(value.length, opts.maxWidth); i++) {
        if (!(i in value)) items.push({ $hole: true });
        else items.push(enc(value[i], { ...c, path: `${c.path}[${i}]` }));
      }
      if (value.length > opts.maxWidth) items.push({ $trunc: 'maxWidth', at: opts.maxWidth, len: value.length });
      return hasHole ? { $sparse: items } : items;
    }
    // plain object (last resort)
    const obj = value as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(obj, '$codec') || Object.prototype.hasOwnProperty.call(obj, '$raw')) {
      // escape reserved keys so the marker namespace stays collision-free
      const c = descend('raw');
      const escaped: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        escaped[k === '$codec' ? '$$codec' : k === '$raw' ? '$$raw' : k] = v;
      }
      return { $raw: enc(escaped, { ...c, path: `${c.path}.raw` }) };
    }
    const c = descend('obj');
    const out: Record<string, unknown> = {};
    const keys = Object.keys(obj);
    for (let i = 0; i < Math.min(keys.length, opts.maxWidth); i++) {
      const k = keys[i]!;
      out[k] = enc(obj[k], { ...c, path: `${c.path}['${escapeKey(k)}']` });
    }
    if (keys.length > opts.maxWidth) out.$trunc = { maxWidth: keys.length };
    return out;
  };

  const decode = (data: unknown): unknown => {
    if (data === null || data === undefined) return data;
    if (Array.isArray(data)) return data.map((e) => decode(e));
    if (typeof data !== 'object') return data;
    const d = data as Record<string, unknown>;
    if (typeof d.$codec === 'string' && byId.has(d.$codec)) {
      const codec = byId.get(d.$codec)!;
      return codec.decode(d.v, decode);
    }
    if (d.$undefined !== undefined) return undefined;
    if (typeof d.$num === 'string') {
      if (d.$num === 'NaN') return NaN;
      if (d.$num === '-0') return -0;
      if (d.$num === 'Infinity') return Infinity;
      return -Infinity;
    }
    if (typeof d.$bigint === 'string') return BigInt(d.$bigint);
    if (typeof d.$symbol === 'string') return Symbol.for(d.$symbol);
    if (d.$function !== undefined && d.$function !== null && typeof d.$function === 'object') {
      const f = d.$function as { name?: string; length?: number; isClass?: boolean };
      const stub = f.isClass
        ? class {}
        : function () { /* opaque function marker — identity is not recoverable */ };
      Object.defineProperty(stub, 'name', { value: f.name ?? 'anonymous' });
      Object.defineProperty(stub, 'length', { value: f.length ?? 0 });
      return stub;
    }
    if (typeof d.$date === 'string') return d.$date === 'invalid' ? new Date(NaN) : new Date(d.$date);
    if (d.$regexp && typeof d.$regexp === 'object') {
      const r = d.$regexp as { source: string; flags: string; lastIndex?: number };
      const rx = new RegExp(r.source, r.flags);
      if (typeof r.lastIndex === 'number') rx.lastIndex = r.lastIndex;
      return rx;
    }
    if (Array.isArray(d.$map)) {
      const m = new Map<unknown, unknown>();
      for (const row of d.$map as Array<[unknown, unknown]>) {
        if (!Array.isArray(row)) continue;
        m.set(decode(row[0]), decode(row[1]));
      }
      return m;
    }
    if (Array.isArray(d.$set)) return new Set((d.$set as unknown[]).map((v) => decode(v)));
    if (d.$typed && typeof d.$typed === 'object') {
      const t = d.$typed as { ctor: string; data: unknown[] };
      const data = t.data.map((v) => (typeof v === 'string' && /^-?\d+n?$/.test(v) ? BigInt(v.replace(/n$/, '')) : v));
      const Ctor = (globalThis as Record<string, unknown>)[t.ctor] as new (x: unknown) => unknown;
      if (typeof Ctor !== 'function') return { $unknownTyped: t.ctor };
      return new Ctor(data);
    }
    if (d.$view && typeof d.$view === 'object') {
      const v = d.$view as { bytes: string; offset?: number };
      const buf = bytesToBuffer(v.bytes);
      return new DataView(buf, v.offset ?? 0);
    }
    if (d.$buffer && typeof d.$buffer === 'object') {
      const b = d.$buffer as { bytes: string };
      const buf = bytesToBuffer(b.bytes);
      return buf;
    }
    if (Array.isArray(d.$sparse)) {
      const items = d.$sparse as unknown[];
      const arr: unknown[] = [];
      items.forEach((item, i) => {
        if (item && typeof item === 'object' && (item as Record<string, unknown>).$hole) return; // hole preserved
        arr[i] = decode(item);
      });
      return arr;
    }
    if (d.$error && typeof d.$error === 'object') {
      const e = d.$error as { name: string; message: string; stackFingerprint?: string; cause?: unknown };
      const err = new Error(e.message) as Error & { name: string; stackFingerprint?: string; cause?: unknown };
      err.name = e.name;
      err.stackFingerprint = e.stackFingerprint;
      if ('cause' in e) err.cause = decode(e.cause);
      return err;
    }
    if (typeof d.$ref === 'string') return { $unresolvedRef: d.$ref };
    if (d.$trunc !== undefined) return { $truncated: d.$trunc };
    if (d.$raw !== undefined) return decode(d.$raw);
    // plain object: decode values (and un-escape reserved keys)
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(d)) {
      const key = k === '$$codec' ? '$codec' : k === '$$raw' ? '$raw' : k;
      out[key] = decode(v);
    }
    return out;
  };

  return {
    encode,
    decode,
    roundtrip: (v) => decode(encode(v)),
  };
}

function escapeKey(k: string): string {
  return k.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll(']', '\\]');
}

function stackFingerprint(stack: string): string {
  // first non-empty frame lines, hashed — stable across machines' prefixes
  const lines = stack.split('\n').filter((l) => l.trim().startsWith('at')).slice(0, 8);
  let h = 0x811c9dc5;
  const s = lines.join('\n');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function base64Bytes(view: DataView): string {
  const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return typeof btoa !== 'undefined' ? btoa(binary) : Buffer.from(binary, 'binary').toString('base64');
}

function bytesToBuffer(b64: string): ArrayBuffer {
  const bin = typeof atob !== 'undefined' ? atob(b64) : Buffer.from(b64, 'base64').toString('binary');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

/** Core value codecs that ship with the engine (used by `ta doctor`). */
export const CORE_CODEC_IDS = [
  'core:undefined', 'core:number', 'core:bigint', 'core:date', 'core:regexp',
  'core:map', 'core:set', 'core:typed-array', 'core:symbol', 'core:cycle',
  'core:sparse-array', 'core:error',
] as const;
