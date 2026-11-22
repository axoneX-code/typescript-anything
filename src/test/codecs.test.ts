import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSerializer } from '../codecs-core.js';
import { canonicalString } from '../canonical.js';

const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });

const EXOTICS: Array<[string, unknown]> = [
  ['undefined', undefined],
  ['nan', NaN],
  ['minus-zero', -0],
  ['infinity', Infinity],
  ['bigint', 2n ** 128n],
  ['date', new Date('2024-02-29T23:59:59.999Z')],
  ['regexp', /ab+c/gis],
  ['map', new Map<unknown, unknown>([[1, 'one'], ['1', 1], [NaN, 'nan']])],
  ['set', new Set(['a', 'a', 'b'])],
  ['typed', new Float64Array([1.5, NaN, -0])],
  ['bigint64', new BigInt64Array([1n, -2n])],
  ['lone-surrogate', 'lone \ud800 surrogate'],
  ['symbol', Symbol.for('typescript-anything:round-trip')],
  ['error', Object.assign(new Error('boom'), { cause: new RangeError('inner') })],
  ['sparse-array', (() => { const a: unknown[] = [1]; a[4] = 5; return a; })()],
  ['deep-object', { a: { b: { c: [{ d: null }, { e: undefined }] } } }],
];

for (const [label, value] of EXOTICS) {
  if (label === 'error') continue; // Error own-property sets differ; asserted structurally below
  test(`codec round-trip: ${label}`, () => {
    const rt = ser.roundtrip(value);
    assert.equal(canonicalString(rt), canonicalString(value), `round-trip drift for ${label}`);
  });
}

test('codec round-trip: error (name, message, cause chain)', () => {
  const rt = ser.roundtrip(EXOTICS.find(([l]) => l === 'error')![1]) as Error & { cause?: Error };
  assert.ok(rt instanceof Error);
  assert.equal(rt.name, 'Error');
  assert.equal(rt.message, 'boom');
  assert.ok(rt.cause instanceof Error);
  assert.equal(rt.cause.name, 'RangeError');
  assert.equal(rt.cause.message, 'inner');
});

test('codec: cycles encoded as refs (identity not revived — documented wire format)', () => {
  const a: Record<string, unknown> = { name: 'cycle' };
  a.self = a;
  const enc = ser.encode(a) as Record<string, unknown>;
  assert.ok(JSON.stringify(enc).includes('$ref'));
  const rt = ser.roundtrip(a) as Record<string, unknown>;
  const revivedSelf = rt.self as Record<string, unknown>;
  assert.equal(revivedSelf.$unresolvedRef !== undefined, true, 'cycles revive as ref markers');
  assert.equal(rt.name, 'cycle');
});

test('codec: arrays decode as arrays', () => {
  const rt = ser.roundtrip({ list: [1, [2, [3, [4]]]] }) as { list: unknown[] };
  assert.ok(Array.isArray(rt.list));
  assert.ok(Array.isArray(rt.list[1]));
});

test('codec: user object with $codec key is wrapped, not confused', () => {
  const tricky = { $codec: 'fake', v: 1 };
  const rt = ser.roundtrip(tricky) as { $codec?: string; v?: number };
  assert.equal(rt.$codec, 'fake');
  assert.equal(rt.v, 1);
});

test('codec: truncation markers for oversized strings', () => {
  const tight = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 10 });
  const enc = tight.encode('01234567890123456789') as Record<string, unknown>;
  assert.equal(enc.$trunc, 'maxString');
});
