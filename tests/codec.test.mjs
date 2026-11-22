import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { encode, decode, canonical, sameEncoded, closeEncoded } = require("../dist/codec.js");

test("codec roundtrips the unrepresentable", () => {
  assert.deepStrictEqual(encode(undefined), { $undefined: true });
  assert.deepStrictEqual(encode(NaN), { $num: "NaN" });
  assert.deepStrictEqual(encode(Infinity), { $num: "Infinity" });
  assert.deepStrictEqual(encode(-Infinity), { $num: "-Infinity" });
  assert.deepStrictEqual(encode(-0), { $num: "-0" });
  assert.ok(Object.is(decode({ $num: "-0" }), -0));
  assert.deepStrictEqual(encode(12345678901234567890n), { $bigint: "12345678901234567890" });
  assert.strictEqual(decode({ $bigint: "12345678901234567890" }), 12345678901234567890n);
});

test("codec handles lone surrogates", () => {
  const s = "a\uDC00b";
  const e = encode(s);
  assert.deepStrictEqual(e, { $utf16: [97, 0xdc00, 98] });
  assert.strictEqual(decode(e), s);
});

test("codec handles containers and temporal values", () => {
  const m = new Map([["b", 1], ["a", NaN]]);
  const e = encode(m);
  assert.deepStrictEqual(e, { $map: [["b", 1], ["a", { $num: "NaN" }]] });
  assert.deepStrictEqual(decode(e), m);

  const st = new Set([1, "x"]);
  assert.deepStrictEqual(decode(encode(st)), st);

  const d = new Date("2024-01-02T03:04:05.678Z");
  assert.deepStrictEqual(encode(d), { $date: "2024-01-02T03:04:05.678Z" });
  assert.strictEqual(+decode(encode(d)), +d);

  const re = /ab/gi;
  assert.strictEqual(encode(re).$regexp, "/ab/gi");
  assert.deepStrictEqual(decode({ $regexp: "/ab/gi" }), /ab/gi);

  assert.deepStrictEqual(encode(new Error("boom")), { $error: "boom" });
});

test("codec handles byte-ish values", () => {
  const u8 = new Uint8Array([1, 2, 255]);
  assert.deepStrictEqual(encode(u8), { $bytes: [1, 2, 255] });
  assert.deepStrictEqual(decode(encode(u8)), u8);

  const f64 = new Float64Array([1.5, -2.5]);
  const e = encode(f64);
  assert.strictEqual(e.$typed.kind, "Float64Array");
  assert.deepStrictEqual(decode(e), f64);

  if (typeof Buffer !== "undefined") {
    const b = Buffer.from([9, 8]);
    assert.deepStrictEqual(encode(b), { $buffer: [9, 8] });
  }
});

test("codec detects cycles and escapes marker collisions", () => {
  const o = { a: 1 };
  o.self = o;
  const e = encode(o);
  assert.deepStrictEqual(e.a, 1);
  assert.deepStrictEqual(e.self, { $cycle: true });

  const trap = { $undefined: true }; // plain object colliding with a marker
  const e2 = encode(trap);
  assert.deepStrictEqual(Object.keys(e2), ["$object"]);
  assert.deepStrictEqual(e2.$object, { $undefined: true });
  assert.deepStrictEqual(decode(e2), trap);
});

test("sameEncoded: key order is significant by default", () => {
  const a = { x: 1, y: 2 };
  const b = { y: 2, x: 1 };
  assert.strictEqual(sameEncoded(a, b, false), false);
  assert.strictEqual(sameEncoded(a, b, true), true);
});

test("closeEncoded: floats get tolerance, structure never", () => {
  assert.ok(closeEncoded(0.1 + 0.2, 0.30000000000000004, 1e-9));
  assert.ok(!closeEncoded(1, 2, 1e-9));
  assert.ok(!closeEncoded({ a: 1 }, { a: 1, b: 2 }, 1e-9));
  assert.ok(!closeEncoded([1, 2], [2, 1], 1e-9));
});

test("canonical preserves key order unless sorting", () => {
  assert.deepStrictEqual(Object.keys(canonical({ b: 1, a: 2 }, false)), ["b", "a"]);
  assert.deepStrictEqual(Object.keys(canonical({ b: 1, a: 2 }, true)), ["a", "b"]);
});
