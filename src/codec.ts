/**
 * Lossless JSON codec for JavaScript values (the recording contract).
 *
 * Every value plain JSON cannot represent is encoded as a marker object; a
 * plain object that would collide with a marker key is escaped behind
 * {"$object": ...}. Key order of plain objects is PRESERVED (JS semantics
 * matter to the diff). CODECS is the machine-readable registry used by the
 * feature index.
 */

import type { FeatureDesc } from "./contracts.js";

export type Json = any;

const MARKERS = new Set([
  "$undefined", "$num", "$bigint", "$utf16", "$map", "$set", "$date",
  "$bytes", "$buffer", "$typed", "$object", "$regexp", "$error", "$cycle",
  "$function", "$symbol", "$ab", "$dv", "$url", "$urlq", "$args", "$ctor",
  "$weak", "$trunc", "$stack", "$getter",
]);

/** Codec registry — each entry is one lossless encoding capability. */
export const CODECS: FeatureDesc[] = [
  { id: "undefined", name: "$undefined codec", category: "codec" },
  { id: "special-num", name: "$num codec (NaN / ±Infinity / -0)", category: "codec" },
  { id: "bigint", name: "$bigint codec", category: "codec" },
  { id: "utf16-lone", name: "$utf16 lone-surrogate codec", category: "codec" },
  { id: "map", name: "$map codec", category: "codec" },
  { id: "set", name: "$set codec", category: "codec" },
  { id: "date", name: "$date codec (invalid dates too)", category: "codec" },
  { id: "regexp", name: "$regexp codec", category: "codec" },
  { id: "error", name: "$error codec (name, message, normalized stack, cause)", category: "codec" },
  { id: "buffer", name: "$buffer codec (Node Buffer)", category: "codec" },
  { id: "typed", name: "$typed codec (every TypedArray kind)", category: "codec" },
  { id: "bytes", name: "$bytes codec (Uint8Array)", category: "codec" },
  { id: "arraybuffer", name: "$ab codec (ArrayBuffer / SharedArrayBuffer)", category: "codec" },
  { id: "dataview", name: "$dv codec (DataView)", category: "codec" },
  { id: "url", name: "$url codec (WHATWG URL)", category: "codec" },
  { id: "urlsearchparams", name: "$urlq codec", category: "codec" },
  { id: "arguments", name: "$args codec (legacy arguments object)", category: "codec" },
  { id: "ctor", name: "$ctor codec (class instance shape)", category: "codec" },
  { id: "symbol", name: "$symbol codec (description)", category: "codec" },
  { id: "function", name: "$function codec (name + FNV fingerprint)", category: "codec" },
  { id: "cycle", name: "$cycle codec (self-referential structures)", category: "codec" },
  { id: "weak", name: "$weak codec (WeakMap/WeakSet skip note)", category: "codec" },
  { id: "truncation", name: "$trunc codec (depth/breadth guards)", category: "codec" },
  { id: "getter-throw", name: "$getter codec (throwing getters recorded, not triggered twice)", category: "codec" },
  { id: "marker-escape", name: "$object marker-collision escape", category: "codec" },
];

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      const p = i > 0 ? s.charCodeAt(i - 1) : 0;
      if (!(p >= 0xd800 && p <= 0xdbff)) return true;
    }
  }
  return false;
}

/** Strip absolute paths and addresses from an Error stack so replays compare. */
export function normalizeStack(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  return stack
    .replace(/\(.*?\)/g, "(fn)") // file paths + line/col
    .replace(/at\s+\S+\s+.*$/gm, "at fn")
    .replace(/\d+:\d+/g, "l:c")
    .split("\n")
    .slice(0, 6)
    .join("\n");
}

function fnv1a32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export interface EncodeOpts {
  /** max nesting depth before $trunc (default 128) */
  maxDepth?: number;
  /** max array/object breadth before $trunc note (default 10000) */
  maxBreadth?: number;
}

export function encode(v: any, seen: any[] = [], opts: EncodeOpts = {}): Json {
  const maxDepth = opts.maxDepth ?? 128;
  const maxBreadth = opts.maxBreadth ?? 10000;
  if (seen.length > maxDepth) return { $trunc: `depth>${maxDepth}` };
  if (v === undefined) return { $undefined: true };
  if (v === null) return null;
  const t = typeof v;
  if (t === "boolean") return v;
  if (t === "string") {
    if (hasLoneSurrogate(v)) {
      // preserve every UTF-16 CODE UNIT (index-wise, so astral pairs keep
      // both halves) — code-point iteration would drop low surrogates
      const units: number[] = [];
      for (let i = 0; i < v.length; i++) units.push(v.charCodeAt(i));
      return { $utf16: units };
    }
    return v;
  }
  if (t === "number") {
    if (Number.isNaN(v)) return { $num: "NaN" };
    if (v === Infinity) return { $num: "Infinity" };
    if (v === -Infinity) return { $num: "-Infinity" };
    if (v === 0 && Object.is(v, -0)) return { $num: "-0" };
    return v;
  }
  if (t === "bigint") return { $bigint: String(v) };
  if (t === "function") return { $function: v.name || "anonymous", fp: fnv1a32(String(v).slice(0, 256)) };
  if (t === "symbol") return { $symbol: v.description ?? "" };

  if (seen.indexOf(v) !== -1) return { $cycle: true };
  const stack = seen.concat([v]);

  if (v instanceof Date) return { $date: isNaN(+v) ? "Invalid" : v.toISOString() };
  if (v instanceof RegExp) return { $regexp: String(v) };
  if (v instanceof Error) {
    const out: any = { name: v.name ?? "Error", message: String(v.message ?? "") };
    const ns = normalizeStack(v.stack);
    if (ns) out.stack = ns;
    if ((v as any).cause !== undefined) out.cause = encode((v as any).cause, stack, opts);
    return { $error: out };
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(v)) {
    return { $buffer: Array.from(v as Buffer).slice(0, maxBreadth) };
  }
  if (typeof URL !== "undefined" && v instanceof URL) return { $url: v.href };
  if (typeof URLSearchParams !== "undefined" && v instanceof URLSearchParams) {
    return { $urlq: v.toString() };
  }
  if (typeof SharedArrayBuffer !== "undefined" && v instanceof SharedArrayBuffer) {
    return { $ab: { kind: "SharedArrayBuffer", bytes: Array.from(new Uint8Array(v as any)) } };
  }
  if (typeof ArrayBuffer !== "undefined" && v instanceof ArrayBuffer) {
    return { $ab: { kind: "ArrayBuffer", bytes: Array.from(new Uint8Array(v)) } };
  }
  if (typeof DataView !== "undefined" && v instanceof DataView) {
    return { $dv: { bytes: Array.from(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)), little: v.byteLength > 0 } };
  }
  if (typeof WeakMap !== "undefined" && v instanceof WeakMap) return { $weak: "WeakMap" };
  if (typeof WeakSet !== "undefined" && v instanceof WeakSet) return { $weak: "WeakSet" };
  if (Array.isArray(v)) {
    if (v.length > maxBreadth) return { $trunc: `len>${maxBreadth}`, head: encode(v.slice(0, maxBreadth), stack, opts) };
    return v.map((x) => encode(x, stack, opts));
  }
  if (v instanceof Map) {
    const entries = Array.from((v as Map<any, any>).entries());
    return { $map: entries.map(([k, x]) => [encode(k, stack, opts), encode(x, stack, opts)]) };
  }
  if (v instanceof Set) {
    return { $set: Array.from((v as Set<any>).values()).map((x) => encode(x, stack, opts)) };
  }
  if (ArrayBuffer.isView(v) && !(v instanceof DataView)) {
    const kind = v.constructor.name;
    if (v instanceof Uint8Array) return { $bytes: Array.from(v) };
    return { $typed: { kind, values: encode(Array.from(v as any), stack, opts) } };
  }
  // legacy arguments object
  if (typeof (v as any).length === "number" && typeof (v as any)[Symbol.iterator] !== "function" && Object.prototype.toString.call(v) === "[object Arguments]") {
    return { $args: encode(Array.from(v as any), stack, opts) };
  }

  const keys = Object.keys(v);
  if (keys.length > maxBreadth) {
    return { $trunc: `keys>${maxBreadth}`, head: encode(Object.fromEntries(keys.slice(0, maxBreadth).map((k) => [k, readProp(v, k)])), stack, opts) };
  }
  const ctor = Object.getPrototypeOf(v)?.constructor?.name;
  const out: any = {};
  for (const k of keys) {
    const got = readProp(v, k);
    if (got === GETTER_THREW) {
      out[k] = { $getter: "threw" };
      continue;
    }
    out[k] = encode(got, stack, opts);
  }
  if (ctor && ctor !== "Object") return { $ctor: ctor, fields: out };
  if (keys.length === 1 && MARKERS.has(keys[0])) return { $object: out };
  return out;
}

const GETTER_THREW = Symbol("getter-threw");

/** Read a property without letting a throwing getter crash the encoder. */
function readProp(v: any, k: string): any {
  try {
    return v[k];
  } catch {
    return GETTER_THREW;
  }
}

export function decode(j: Json): any {
  if (j === null || j === undefined) return j;
  if (typeof j === "boolean" || typeof j === "number" || typeof j === "string") return j;
  if (Array.isArray(j)) return j.map(decode);
  if (typeof j !== "object") return j;
  const keys = Object.keys(j);
  if (keys.length === 1) {
    const [k] = keys;
    const v = (j as any)[k];
    switch (k) {
      case "$undefined": return undefined;
      case "$num":
        if (v === "NaN") return NaN;
        if (v === "Infinity") return Infinity;
        if (v === "-Infinity") return -Infinity;
        if (v === "-0") return -0;
        return v;
      case "$bigint": return BigInt(v as string);
      case "$utf16": {
        let s = "";
        const units = v as number[];
        for (let i = 0; i < units.length; i += 8192) {
          s += String.fromCharCode.apply(null, units.slice(i, i + 8192) as any);
        }
        return s;
      }
      case "$map": return new Map((v as [Json, Json][]).map(([a, b]) => [decode(a), decode(b)]));
      case "$set": return new Set((v as Json[]).map(decode));
      case "$date": return v === "Invalid" ? new Date(NaN) : new Date(v as string);
      case "$regexp": {
        const src = String(v);
        const lastSlash = src.lastIndexOf("/");
        return new RegExp(src.slice(1, lastSlash), src.slice(lastSlash + 1));
      }
      case "$error": {
        const e: any = new Error(v.message ?? "");
        e.name = v.name ?? "Error";
        if (v.stack) e.stack = v.stack;
        if (v.cause !== undefined) (e as any).cause = decode(v.cause);
        return e;
      }
      case "$bytes": return new Uint8Array((v as number[]));
      case "$buffer":
        return typeof Buffer !== "undefined" ? Buffer.from(v as number[]) : new Uint8Array(v as number[]);
      case "$typed": {
        const TypedCtor = (globalThis as any)[v.kind];
        if (typeof TypedCtor !== "function") throw new Error(`unknown typed array kind: ${v.kind}`);
        return new TypedCtor(decode(v.values));
      }
      case "$ab": return new Uint8Array((v as any).bytes).buffer;
      case "$dv": return new DataView(new Uint8Array((v as any).bytes).buffer);
      case "$url": return new URL(v as string);
      case "$urlq": return new URLSearchParams(v as string);
      case "$args": case "$weak": case "$trunc": case "$getter": case "$stack": return decode(v);
      case "$ctor": return decodePlain(v.fields ?? {});
      case "$object": return decodePlain(v);
      case "$cycle": return undefined;
      case "$function": return undefined;
      case "$symbol": return undefined;
    }
  }
  const out: any = {};
  for (const k of keys) out[k] = decode((j as any)[k]);
  return out;
}

/** Rebuild a plain object WITHOUT the single-key marker shortcut (for $object). */
function decodePlain(j: Json): any {
  if (j === null || typeof j !== "object") return decode(j);
  const out: any = {};
  for (const k of Object.keys(j)) out[k] = decode((j as any)[k]);
  return out;
}

/** Rebuild an encoded value with object keys optionally sorted (for --ignore-key-order). */
export function canonical(v: Json, sort: boolean): Json {
  if (Array.isArray(v)) return v.map((x) => canonical(x, sort));
  if (v !== null && typeof v === "object") {
    const keys = Object.keys(v);
    if (sort) keys.sort();
    const out: any = {};
    for (const k of keys) out[k] = canonical(v[k], sort);
    return out;
  }
  return v;
}

/** Byte-level (string-level) equality of two ENCODED values. */
export function sameEncoded(a: Json, b: Json, sort: boolean): boolean {
  return JSON.stringify(canonical(a, sort)) === JSON.stringify(canonical(b, sort));
}

/** Structural equality with float tolerance (fast-anything / rust-anything semantics). */
export function closeEncoded(a: Json, b: Json, tol: number): boolean {
  if (typeof a === "number" && typeof b === "number") {
    if (a === b) return true;
    if (Number.isNaN(a) && Number.isNaN(b)) return true;
    const scale = Math.max(Math.abs(a), Math.abs(b), 1);
    return Math.abs(a - b) <= tol * scale;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!closeEncoded(a[i], b[i], tol)) return false;
    return true;
  }
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
      if (!closeEncoded((a as any)[k], (b as any)[k], tol)) return false;
    }
    return true;
  }
  return a === b;
}
