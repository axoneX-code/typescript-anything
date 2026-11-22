import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
const require = createRequire(import.meta.url);
const { near, validateTolerance } = require("../dist/tolerance.js");
const { stripMarked, appendMarked, hasMarked } = require("../dist/markers.js");
const { fingerprintFiles } = require("../dist/fingerprint.js");
const { generateArgs } = require("../dist/generate.js");

test("tolerance: relative above 1, absolute below", () => {
  assert.ok(near(1.0000001, 1.0, 1e-6));
  assert.ok(near(0.0, 1e-13, 1e-9)); // absolute band below 1
  assert.ok(!near(1.0, 1.5, 1e-9));
  assert.throws(() => validateTolerance(1));
  assert.throws(() => validateTolerance(-0.1));
});

test("markers: strip restores the file byte-for-byte (CRLF aware)", () => {
  for (const nl of ["\n", "\r\n"]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-"));
    const f = path.join(dir, "orig.js");
    const original = "const a = 1;" + nl + "module.exports.f = () => 1;" + nl;
    fs.writeFileSync(f, original);
    appendMarked(f, "unit1", "// shim body");
    assert.ok(hasMarked(f, "unit1"));
    assert.notStrictEqual(fs.readFileSync(f, "utf8"), original);
    fs.writeFileSync(f, stripMarked(fs.readFileSync(f, "utf8"), "unit1"));
    assert.strictEqual(fs.readFileSync(f, "utf8"), original);
  }
});

test("fingerprint changes when a byte changes", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-"));
  const f = path.join(dir, "a.js");
  fs.writeFileSync(f, "let x = 1;");
  const h1 = fingerprintFiles([f], dir);
  fs.writeFileSync(f, "let x = 2;");
  const h2 = fingerprintFiles([f], dir);
  assert.notStrictEqual(h1, h2);
  assert.strictEqual(h1.length, 64); // sha256 hex
});

test("generator: deterministic, arity-matched, trap-laden", () => {
  const a = generateArgs("fn", 2, 30);
  const b = generateArgs("fn", 2, 30);
  assert.strictEqual(JSON.stringify(a), JSON.stringify(b));
  assert.ok(a.every((args) => args.length === 2));
  assert.ok(a.length > 30); // traps appended
  assert.ok(a.some((args) => args.includes("İstanbul")));
  assert.ok(a.some((args) => args.includes(2147483648)));
});
