import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferType } from '../infer.js';
import { markBegin, markEnd, countMarkers, stripMarkerBlocks } from '../markers.js';

test('infer: primitives', () => {
  assert.equal(inferType([1, 2, 3]).tsType, 'number');
  assert.equal(inferType(['a', 'b']).tsType, 'string');
  assert.equal(inferType([true]).tsType, 'boolean');
});

test('infer: null unions', () => {
  assert.equal(inferType([1, null]).tsType, 'number | null');
  assert.equal(inferType(['a', undefined]).tsType, 'string | undefined');
});

test('infer: arrays of homogeneous elements', () => {
  assert.equal(inferType([[1], [2], [3]]).tsType, 'number[]');
});

test('infer: Map and Set', () => {
  assert.equal(inferType([new Map([['k', 1]])]).tsType.includes('Map<string, number>'), true);
  assert.equal(inferType([new Set(['a'])]).tsType, 'Set<string>');
});

test('infer: object shapes produce inline types', () => {
  const t = inferType([{ name: 'x', age: 3 }]);
  assert.ok(t.tsType.includes('name: string'));
  assert.ok(t.tsType.includes('age: number'));
});

test('infer: deep nesting terminates (regression: exponential blowup)', () => {
  // 64-deep nested structure used to explode exponentially before the depth cap.
  let deep: unknown = { key: null };
  for (let i = 0; i < 60; i++) deep = { key: [deep] };
  const t0 = Date.now();
  const t = inferType([deep]);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `inference on deep nesting took ${elapsed}ms`);
  assert.equal(typeof t.tsType, 'string');
});

test('infer: wide unions collapse to unknown', () => {
  const t = inferType([1, 'a', true, null, undefined, {}, [], () => 0, 5n]);
  assert.ok(t.tsType.includes('unknown'), t.tsType);
});

test('markers: begin/end helpers format', () => {
  assert.equal(markBegin('port:types'), '// >>> typescript-anything: port:types >>>');
  assert.equal(markEnd('port:types'), '// <<< typescript-anything: port:types <<<');
});

test('markers: strip restores byte-exact source (LF)', () => {
  const source = 'const a = 1;\nconst b = 2;\n';
  const marked = source + markBegin('x') + '\nadded line\n' + markEnd('x') + '\n';
  const { text, removed } = stripMarkerBlocks(marked);
  assert.equal(removed, 1);
  assert.equal(text, source);
});

test('markers: strip is CRLF-aware', () => {
  const source = 'const a = 1;\r\nconst b = 2;\r\n';
  const marked = source + markBegin('x') + '\r\nadded line\r\n' + markEnd('x') + '\r\n';
  const { text, removed } = stripMarkerBlocks(marked);
  assert.equal(removed, 1);
  assert.equal(text, source);
});

test('markers: count detects unbalanced blocks', () => {
  const bad = markBegin('x') + '\ncontent without end\n';
  const stats = countMarkers(bad);
  assert.equal(stats.unbalanced.length, 1);
  const good = markBegin('x') + '\ncontent\n' + markEnd('x') + '\n';
  assert.deepEqual(countMarkers(good).unbalanced, []);
});
