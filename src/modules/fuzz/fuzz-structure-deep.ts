import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-structure-deep — structural stress payloads. Iteratively built nesting
 * up to 300 levels (so the generator itself cannot stack-overflow), sparse
 * arrays with real holes, delete-punched holes, trailing holes, arrays capped
 * at 5000 wide, and objects where 0 and '0' collide and integer-like keys
 * enumerate in ascending order regardless of insertion order.
 */

const deepCorpus: Corpus = {
  id: 'fuzz-structure-deep:depth',
  name: 'Deep nesting',
  category: 'structure',
  description: 'Objects, arrays, and mixed chains nested up to 300 levels — built iteratively from the leaf up.',
  generate(rng: Rng): unknown {
    const depth = rng.int(120, 300);
    const shape = rng.pick(['object', 'array', 'mixed'] as const);
    let node: unknown = rng.pick([rng.int(-9, 9), rng.string(3), null, rng.bool(), rng.float(-1, 1)]);
    if (shape === 'object') {
      for (let i = 0; i < depth; i++) node = { a: node };
    } else if (shape === 'array') {
      for (let i = 0; i < depth; i++) node = [node];
    } else {
      for (let i = 0; i < depth; i++) node = i % 2 === 0 ? { key: node } : [node];
    }
    return node;
  },
};

const sparseCorpus: Corpus = {
  id: 'fuzz-structure-deep:sparse',
  name: 'Sparse arrays and holes',
  category: 'structure',
  description: 'Never-assigned holes, delete-punched holes, and trailing holes — all equal to undefined, none equal to each other.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Literal-style holes: only some slots ever assigned.
      const len = rng.int(6, 24);
      const a = new Array(len);
      for (let i = 0; i < rng.int(1, 3); i++) a[rng.int(0, len - 1)] = rng.int(0, 999);
      return a;
    }
    if (mode === 1) {
      // Dense first, then holes punched with delete.
      const a: unknown[] = [];
      for (let i = 0; i < rng.int(6, 16); i++) a.push(rng.int(-99, 99));
      for (let i = 0; i < rng.int(1, 4); i++) delete a[rng.int(0, a.length - 1)];
      return a;
    }
    // Trailing holes via length extension.
    const a: unknown[] = [rng.int(0, 9), rng.string(2)];
    a.length = a.length + rng.int(2, 6);
    return a;
  },
};

const wideCorpus: Corpus = {
  id: 'fuzz-structure-deep:wide',
  name: 'Wide arrays',
  category: 'structure',
  description: 'Arrays up to 5000 wide (10k requests clamp) of uniform or mixed-kinds values with undefined-vs-hole contrast.',
  generate(rng: Rng): unknown {
    const n = rng.int(1000, 5000);
    const kind = rng.pick(['ints', 'strings', 'mixed'] as const);
    const a: unknown[] = new Array(n);
    for (let i = 0; i < n; i++) {
      if (kind === 'ints') a[i] = rng.int(-9, 9);
      else if (kind === 'strings') a[i] = rng.string(2);
      // Mixed: explicit undefined entries are OWN properties, unlike holes.
      else a[i] = rng.int(0, 4) === 4 ? undefined : rng.int(-9, 9);
    }
    return a;
  },
};

const indexedCorpus: Corpus = {
  id: 'fuzz-structure-deep:indexed',
  name: 'Mixed index keys',
  category: 'structure',
  description: "0 vs '0' as one slot, arguments-like non-arrays with mismatched length, and integer-like keys enumerating in ascending order.",
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // 0 and '0' are one slot: assignment order decides the survivor.
      const o: Record<string, unknown> = {};
      o[0] = 'first';
      o['0'] = 'second';
      return { object: o, keyCount: Object.keys(o).length, survivor: o[0] };
    }
    if (mode === 1) {
      // Arguments-like: has length and indices, is not an Array, and the length lies.
      const o: Record<string, unknown> = { length: rng.pick([0, 1, 2, 3, 5] as const) };
      o[0] = 'a';
      o[1] = 'b';
      o[2] = 'c';
      return { object: o, isArray: Array.isArray(o), keyOrder: Object.keys(o) };
    }
    // Integer-like keys enumerate in ascending numeric order regardless of insertion.
    const o: Record<string, unknown> = {};
    o['10'] = 'ten';
    o['2'] = 'two';
    o['9'] = 'nine';
    o['1'] = 'one';
    o['b'] = 'letterB';
    o['a'] = 'letterA';
    return { object: o, keyOrder: Object.keys(o) };
  },
};

const m: Module = {
  id: 'fuzz-structure-deep',
  name: 'Structure Depth Fuzzer',
  category: 'fuzz',
  description: '300-deep nesting, sparse and punched holes, 5000-wide arrays, and mixed-index-key objects with computed enumeration verdicts.',
  keywords: ['structure', 'deep', 'sparse', 'holes', 'wide', 'fuzz'],
  features: [
    { id: 'fuzz-structure-deep:deep-nesting', name: 'Deep nesting', description: 'Object, array, and mixed chains nested 120-300 levels, built iteratively.', kind: 'corpus' },
    { id: 'fuzz-structure-deep:sparse-holes', name: 'Sparse holes', description: 'Never-assigned, delete-punched, and trailing holes with undefined equivalence.', kind: 'corpus' },
    { id: 'fuzz-structure-deep:wide-arrays', name: 'Wide arrays', description: '1000-5000-element arrays with uniform and mixed kinds including explicit undefined.', kind: 'corpus' },
    { id: 'fuzz-structure-deep:mixed-index-keys', name: 'Mixed index keys', description: "0 vs '0' collisions, arguments-like non-arrays, and numeric-key enumeration order.", kind: 'corpus' },
    { id: 'fuzz-structure-deep:case-stats', name: 'Fuzz case tally', description: 'Subscribes to fuzz:case and tallies fired/threw counts for this module\'s corpora into the store.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCorpus(deepCorpus);
    ctx.registerCorpus(sparseCorpus);
    ctx.registerCorpus(wideCorpus);
    ctx.registerCorpus(indexedCorpus);
    ctx.on('fuzz:case', (payload) => {
      try {
        const p = payload as { corpus?: string; ok?: boolean };
        if (typeof p.corpus !== 'string' || !p.corpus.startsWith('fuzz-structure-deep:')) return;
        const stats = ctx.store.get<{ fired: number; threw: number }>('fuzz-structure-deep:stats') ?? { fired: 0, threw: 0 };
        stats.fired++;
        if (p.ok === false) stats.threw++;
        ctx.store.set('fuzz-structure-deep:stats', stats);
      } catch {
        // stats bookkeeping must never break the fuzz loop
      }
    });
  },
};

export default m;
