import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-json-exotic — JSON text that breaks naive parsers and serializers.
 * Duplicate keys (plain and escaped spellings that collide after unescaping),
 * __proto__ / constructor keys that JSON.parse turns into own properties,
 * '1e999' overflowing to an Infinity that JSON.stringify re-emits as null,
 * BOM-prefixed text, top-level scalars, the empty key, and ~200-deep arrays.
 */

const BOM = '\ufeff';
const DUP_KEYS = ['a', 'b', 'k', 'x'] as const;

function depthOf(value: unknown): number {
  if (Array.isArray(value)) {
    return 1 + Math.max(0, ...value.slice(0, 1).map(depthOf));
  }
  if (value !== null && typeof value === 'object') {
    let max = 0;
    for (const v of Object.values(value as Record<string, unknown>)) {
      max = Math.max(max, depthOf(v));
    }
    return 1 + max;
  }
  return 0;
}

const duplicatesCorpus: Corpus = {
  id: 'fuzz-json-exotic:duplicates',
  name: 'Duplicate keys',
  category: 'json',
  description: '{"a":1,"a":2} with last-wins verdicts, plus escaped spellings that collide after unescaping.',
  generate(rng: Rng): unknown {
    const key = rng.pick(DUP_KEYS);
    const v1 = rng.int(-9, 9);
    const v2 = rng.int(-9, 9);
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const text = `{"${key}":${v1},"${key}":${v2}}`;
      return { text, parsed: JSON.parse(text), lastWins: v2, firstValueLost: v1 };
    }
    if (mode === 1) {
      // "\\u0061" unescapes to "a" — a duplicate the parser only sees after decoding.
      const escaped = key
        .split('')
        .map((c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
        .join('');
      const text = `{"${escaped}":${v1},"${key}":${v2}}`;
      return { text, parsed: JSON.parse(text), duplicateAfterUnescape: true, lastWins: v2 };
    }
    // Duplicates in disjoint nested objects — legal, last-wins per object only.
    const k2 = rng.pick(DUP_KEYS);
    const text = `{"${key}":${v1},"outer":{"${k2}":1,"${k2}":2},"${key}":${v2}}`;
    return { text, parsed: JSON.parse(text) };
  },
};

const protoKeysCorpus: Corpus = {
  id: 'fuzz-json-exotic:proto-keys',
  name: 'Prototype-chain keys',
  category: 'json',
  description: '__proto__ and constructor.prototype payloads that JSON.parse defines as own properties — inert until a naive merge walks them.',
  generate(rng: Rng): unknown {
    const v = rng.int(1, 99);
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // JSON.parse uses DefineOwnProperty: __proto__ becomes an OWN data property.
      const text = `{"__proto__":{"polluted":true,"v":${v}}}`;
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return {
        text,
        parsed,
        ownKeys: Object.keys(parsed),
        hasOwnProtoKey: Object.prototype.hasOwnProperty.call(parsed, '__proto__'),
        seesPolluted: parsed['__proto__'] !== undefined,
      };
    }
    if (mode === 1) {
      // constructor.prototype chains in text: inert in parse, live in naive merges.
      const text = `{"a":{"constructor":{"prototype":{"leaked":${v}}}}}`;
      return { text, parsed: JSON.parse(text) };
    }
    // An object with an own __proto__ key round-trips through stringify.
    const o: Record<string, unknown> = {};
    Object.defineProperty(o, '__proto__', { value: { polluted: true, v }, enumerable: true });
    const text = JSON.stringify(o);
    return { text, roundTrip: JSON.parse(text), ownKeys: Object.keys(o) };
  },
};

const numbersCorpus: Corpus = {
  id: 'fuzz-json-exotic:numbers',
  name: 'Overflowing JSON numbers',
  category: 'json',
  description: "'1e999' parsing to Infinity and re-serializing to null; '-0.0e-0' to -0 — the JSON number cliff.",
  generate(rng: Rng): unknown {
    const text = rng.pick(['1e999', '-1e999', '1e-999', '2e308', '1e400', '-0.0e-0', '0.1e1', '1e309'] as const);
    const parsed = JSON.parse(text) as number;
    return {
      text,
      parsed,
      roundTrip: JSON.stringify(parsed), // Infinity and -Infinity become "null"
      isMinusZero: Object.is(parsed, -0),
      overflowedToInfinity: parsed === Infinity || parsed === -Infinity,
    };
  },
};

const bomScalarsCorpus: Corpus = {
  id: 'fuzz-json-exotic:bom-scalars',
  name: 'BOM, scalars, and depth',
  category: 'json',
  description: 'BOM-prefixed text JSON.parse rejects, top-level scalars it accepts, the empty key, and ~200-deep arrays.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) {
      // BOM-prefixed JSON: a valid file convention, a parse error in-engine.
      const text = `${BOM}{"a":${rng.int(0, 99)}}`;
      return { text, note: 'JSON.parse throws on the BOM; layers that strip it silently diverge' };
    }
    if (mode === 1) {
      const text = rng.pick(['42', '"x"', 'true', 'false', 'null', '-0', '1e999'] as const);
      return { text, parsed: JSON.parse(text) };
    }
    if (mode === 2) {
      // The empty-string key, twice — legal and last-wins.
      const text = `{"":${rng.int(0, 9)},"":${rng.int(10, 99)}}`;
      return { text, parsed: JSON.parse(text) };
    }
    // Deeply nested arrays capped at 200 levels.
    const n = rng.int(80, 200);
    const text = '['.repeat(n) + '0' + ']'.repeat(n);
    return { text, depth: depthOf(JSON.parse(text)) };
  },
};

const m: Module = {
  id: 'fuzz-json-exotic',
  name: 'Exotic JSON Fuzzer',
  category: 'fuzz',
  description: 'Duplicate keys, __proto__ payloads, Infinity-producing number literals, BOM-prefixed text, top-level scalars, and capped-depth arrays.',
  keywords: ['json', 'parse', 'duplicate-keys', 'prototype', 'fuzz'],
  features: [
    { id: 'fuzz-json-exotic:duplicate-keys', name: 'Duplicate keys', description: 'Plain and escape-colliding duplicate keys with last-wins verdicts.', kind: 'corpus' },
    { id: 'fuzz-json-exotic:proto-keys', name: 'Proto keys', description: '__proto__ and constructor.prototype text shapes and their own-property parse semantics.', kind: 'corpus' },
    { id: 'fuzz-json-exotic:number-overflow', name: 'Number overflow', description: "'1e999' to Infinity and back to null through JSON.stringify.", kind: 'corpus' },
    { id: 'fuzz-json-exotic:bom-json', name: 'BOM JSON', description: 'BOM-prefixed text, top-level scalars, the empty key, and ~200-deep arrays.', kind: 'corpus' },
    { id: 'fuzz-json-exotic:case-stats', name: 'Fuzz case tally', description: 'Subscribes to fuzz:case and tallies fired/threw counts for this module\'s corpora into the store.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCorpus(duplicatesCorpus);
    ctx.registerCorpus(protoKeysCorpus);
    ctx.registerCorpus(numbersCorpus);
    ctx.registerCorpus(bomScalarsCorpus);
    ctx.on('fuzz:case', (payload) => {
      try {
        const p = payload as { corpus?: string; ok?: boolean };
        if (typeof p.corpus !== 'string' || !p.corpus.startsWith('fuzz-json-exotic:')) return;
        const stats = ctx.store.get<{ fired: number; threw: number }>('fuzz-json-exotic:stats') ?? { fired: 0, threw: 0 };
        stats.fired++;
        if (p.ok === false) stats.threw++;
        ctx.store.set('fuzz-json-exotic:stats', stats);
      } catch {
        // stats bookkeeping must never break the fuzz loop
      }
    });
  },
};

export default m;
