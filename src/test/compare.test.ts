import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepCompare } from '../compare.js';
import { createSerializer } from '../codecs-core.js';
import { canonicalString } from '../canonical.js';

const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });

type Opts = Parameters<typeof deepCompare>[3];
const FLOAT: Opts = { floatRelEps: 1e-9, unicodeNormalization: 'NFC', ignoreKeyOrder: true, setOrderInsensitive: true, minusZeroStrict: false, nanEquals: true };
const EXACT: Opts = { floatRelEps: 0, unicodeNormalization: 'none', ignoreKeyOrder: true, setOrderInsensitive: true, minusZeroStrict: true, nanEquals: false };

test('diff: float relative tolerance passes near-identical numbers', () => {
  assert.equal(deepCompare({ x: 1 }, { x: 1.0000000000001 }, [], FLOAT).equal, true);
});

test('diff: real numeric differences diverge', () => {
  assert.equal(deepCompare({ x: 1 }, { x: 2 }, [], FLOAT).equal, false);
});

test('diff: NaN equal to NaN in float profile', () => {
  assert.equal(deepCompare(NaN, NaN, [], FLOAT).equal, true);
});

test('diff: NaN flagged in exact profile', () => {
  assert.equal(deepCompare(NaN, NaN, [], EXACT).equal, false);
});

test('diff: -0 vs +0 equal when lax, divergent when strict', () => {
  assert.equal(deepCompare(-0, 0, [], FLOAT).equal, true);
  assert.equal(deepCompare(-0, 0, [], EXACT).equal, false);
});

test('diff: set order insensitivity (sets dedupe members)', () => {
  assert.equal(deepCompare(new Set(['a', 'b', 'a']), new Set(['a', 'a', 'b']), [], FLOAT).equal, true);
  const SENSITIVE: Parameters<typeof deepCompare>[3] = { ...FLOAT, setOrderInsensitive: false };
  assert.equal(deepCompare(new Set([1, 2]), new Set([2, 1]), [], SENSITIVE).equal, false);
  assert.equal(deepCompare(new Set(['a', 'b']), new Set(['a', 'c']), [], FLOAT).equal, false);
});

test('diff: map order-insensitive comparison', () => {
  const a = new Map([['x', 1], ['y', 2]]);
  const b = new Map([['y', 2], ['x', 1]]);
  assert.equal(deepCompare(a, b, [], FLOAT).equal, true);
});

test('diff: unicode NFC/NFD equivalence under normalization', () => {
  const nfc = 'e\u0301';
  const nfd = 'é';
  assert.equal(deepCompare(nfd, nfc, [], FLOAT).equal, true);
});

test('diff: divergence path is precise', () => {
  const out = deepCompare({ a: { b: { c: 1 } } }, { a: { b: { c: 2 } } }, [], FLOAT);
  assert.equal(out.equal, false);
  assert.equal(out.path, "$['a']['b']['c']");
});

test('diff: typed arrays compare byte-wise with float tolerance', () => {
  assert.equal(deepCompare(new Float64Array([0.1, 0.2]), new Float64Array([0.1, 0.2]), [], FLOAT).equal, true);
});

test('diff: error identity (name+message) matters', () => {
  assert.equal(deepCompare(new TypeError('x'), new TypeError('x'), [], FLOAT).equal, true);
  assert.equal(deepCompare(new TypeError('x'), new RangeError('x'), [], FLOAT).equal, false);
});

test('diff: canonical string is stable and order-insensitive for objects', () => {
  assert.equal(canonicalString({ b: 1, a: 2 }), canonicalString({ a: 2, b: 1 }));
  assert.notEqual(canonicalString({ b: 1, a: 2 }), canonicalString({ a: 2, b: 2 }));
});

test('diff: encoded then decoded values compare equal to originals', () => {
  const value = { nan: NaN, big: 42n, when: new Date(0), tags: new Set(['x']) };
  const rt = ser.roundtrip(value);
  assert.equal(deepCompare(value, rt, [], FLOAT).equal, true);
});
