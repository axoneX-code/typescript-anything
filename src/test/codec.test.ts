/** Codec tests: every marker round-trips losslessly. */

import { describe, it } from "../selftest.js";
import { encode, decode, closeEncoded, sameEncoded, normalizeStack } from "../codec.js";

describe("codec", () => {
  it("round-trips primitives and special numbers", (t) => {
    const vals: unknown[] = [undefined, null, true, 3, "x", NaN, -0, Infinity, -Infinity, 1e21, 5e-324];
    for (const v of vals) {
      const back = decode(encode(v));
      if (typeof v === "number") t.ok(Object.is(back, v), `number ${String(v)} round-trips (Object.is)`);
      else t.eq(back, v, `value ${String(v)} round-trips`);
    }
  });

  it("round-trips bigint, Date, RegExp, Map, Set", (t) => {
    const v = { big: 2n ** 63n, d: new Date(0), r: /ab+c/gi, m: new Map<any, any>([["k", 1], [2, "v"]]), s: new Set([1, "a"]) };
    const back: any = decode(encode(v));
    t.ok(typeof back.big === "bigint" && back.big === v.big, "bigint survives");
    t.ok(back.d instanceof Date && back.d.getTime() === 0, "Date survives");
    t.ok(back.r instanceof RegExp && back.r.source === "ab+c" && back.r.flags === "gi", "RegExp survives");
    t.ok(back.m instanceof Map && back.m.size === 2 && back.m.get("k") === 1, "Map survives");
    t.ok(back.s instanceof Set && back.s.size === 2 && back.s.has("a"), "Set survives");
  });

  it("round-trips lone surrogates and astral pairs", (t) => {
    const s = "a\uD800b\uDFFFc😀d";
    const back = decode(encode(s));
    t.eq(back, s, "lone surrogates survive the JSONL hop");
  });

  it("encodes typed arrays, buffers, arraybuffers", (t) => {
    const v = { u8: new Uint8Array([1, 2, 3]), f64: new Float64Array([1.5]), ab: new ArrayBuffer(4) };
    const back: any = decode(encode(v));
    t.ok(back.u8 instanceof Uint8Array && back.u8[1] === 2, "Uint8Array");
    t.ok(back.f64 instanceof Float64Array && back.f64[0] === 1.5, "Float64Array");
    t.ok(back.ab instanceof ArrayBuffer, "ArrayBuffer");
  });

  it("preserves key order (JS semantics)", (t) => {
    const a = encode({ b: 1, a: 2 });
    const b = encode({ a: 2, b: 1 });
    t.ok(!sameEncoded(a, b, false), "key order is significant by default");
    t.ok(sameEncoded(a, b, true), "--ignore-key-order makes them equal");
  });

  it("handles cycles without throwing", (t) => {
    const a: any = { name: "cycle" };
    a.self = a;
    const e = encode(a);
    t.eq((e as any).name, "cycle", "cycle encoded, depth-guarded");
    t.ok(decode(e) !== undefined, "cycle decodes");
  });

  it("escapes marker-colliding objects", (t) => {
    const v = { $num: "NaN" };
    const back: any = decode(encode(v));
    t.eq(back.$num, "NaN", "colliding key preserved via $object escape");
  });

  it("float tolerance semantics", (t) => {
    t.ok(closeEncoded(encode(0.1 + 0.2), encode(0.3), 1e-9), "0.1+0.2 tolerated at 1e-9");
    t.ok(!closeEncoded(encode(0.1 + 0.2), encode(0.3), 0), "exact byte diff catches float error");
    t.ok(closeEncoded(encode(NaN), encode(NaN), 0), "NaN == NaN under tolerance");
    t.ok(!closeEncoded(encode(-0), encode(0), 0), "-0 !== 0 byte-exactly");
  });

  it("normalizes stacks", (t) => {
    const n = normalizeStack("Error: x\n    at foo (/abs/path/file.ts:12:3)\n    at bar (/other/file.js:4:5)");
    t.ok(n !== undefined && !n.includes("/abs/path") && !n.includes("12:3"), "paths and positions stripped");
  });
});
