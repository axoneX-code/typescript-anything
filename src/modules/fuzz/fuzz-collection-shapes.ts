import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-collection-shapes — Map/Set key semantics. NaN keys collapse into one
 * SameValueZero key no matter the spelling, -0 and +0 are one key while
 * Object.is disagrees, structurally-equal objects stay two identity keys,
 * re-setting an existing key keeps its original slot (the LRU bug) while
 * delete+re-set moves it to the end, and empty collections come in every
 * flavor. All sizes and orders are computed from the live runtime.
 */

const nanKeysCorpus: Corpus = {
  id: 'fuzz-collection-shapes:nan-keys',
  name: 'NaN map keys',
  category: 'collection',
  description: 'Two NaN spellings, one SameValueZero key: Map and Set deduplicate NaN while Object.is(NaN, NaN) is true.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const m = new Map<unknown, unknown>();
      m.set(0 / 0, 'first');
      m.set(Number('not-a-number'), 'second');
      return { map: m, size: m.size, objectIsSame: Object.is(0 / 0, Number('not-a-number')) };
    }
    if (mode === 1) {
      // Set.add(NaN) twice: one entry, per SameValueZero.
      const s = new Set<unknown>([NaN, 0 / 0, Number('x'), NaN]);
      return { set: s, size: s.size };
    }
    // NaN, undefined, and null are all distinct keys.
    const m = new Map<unknown, unknown>();
    m.set(NaN, 'nan');
    m.set(undefined, 'undef');
    m.set(null, 'null');
    return { map: m, size: m.size };
  },
};

const minusZeroCorpus: Corpus = {
  id: 'fuzz-collection-shapes:minuszero-key',
  name: 'Minus-zero keys',
  category: 'collection',
  description: 'Map/Set treat -0 and +0 as one key (the second set overwrites the first) while Object.is says they differ.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const m = new Map<unknown, unknown>();
      m.set(0, 'plus');
      m.set(-0, 'minus');
      return { map: m, size: m.size, survivingValue: m.get(0), objectIsZeroPair: Object.is(0, -0) };
    }
    const s = new Set<unknown>([0, -0, -0, 0]);
    return { set: s, size: s.size, objectIsZeroPair: Object.is(0, -0) };
  },
};

const identityKeysCorpus: Corpus = {
  id: 'fuzz-collection-shapes:identity-keys',
  name: 'Identity keys',
  category: 'collection',
  description: 'Structurally equal but referentially distinct objects stay two keys; the same reference reused is one; a Map can even key itself.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const a = { k: rng.int(0, 9) };
      const b = { k: a['k'] };
      const m = new Map<unknown, unknown>();
      m.set(a, 'first').set(b, 'second');
      return { map: m, size: m.size, structurallyEqual: JSON.stringify(a) === JSON.stringify(b) };
    }
    if (mode === 1) {
      const shared = [rng.int(0, 9)];
      const m = new Map<unknown, unknown>();
      m.set(shared, 'x').set(shared, 'y');
      return { map: m, size: m.size, value: m.get(shared) };
    }
    // A Map whose key is itself — self-referential entries.
    const m = new Map<unknown, unknown>();
    m.set(m, 'self');
    return { map: m, size: m.size, selfKeyPresent: m.get(m) !== undefined };
  },
};

const lruEmptyCorpus: Corpus = {
  id: 'fuzz-collection-shapes:lru-empty',
  name: 'LRU order and empties',
  category: 'collection',
  description: 'Re-setting a key keeps its original slot, delete+re-set moves it to the end, and empty Maps and Sets in every flavor.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) {
      // Re-set keeps the ORIGINAL slot: order stays a,b,c — LRU ports get this wrong.
      const m = new Map<string, unknown>();
      m.set('a', 1).set('b', 2).set('c', 3).set('a', 99);
      return { map: m, order: [...m.keys()], size: m.size };
    }
    if (mode === 1) {
      // delete + re-set moves the key to the end.
      const m = new Map<string, unknown>();
      m.set('a', 1).set('b', 2).set('a', 3).delete('a');
      m.set('a', 4);
      return { map: m, order: [...m.keys()] };
    }
    if (mode === 2) {
      // Empty twins: fresh, and delete-to-empty.
      const key = rng.int(0, 9);
      const s = new Set<number>([key]);
      s.delete(key);
      const m = new Map<string, unknown>();
      m.set('x', 1);
      m.delete('x');
      return { set: s, setSize: s.size, map: m, mapSize: m.size, mapOrder: [...m.keys()] };
    }
    // Born-empty collections with a length-like property that lies about them.
    const empty = new Map<unknown, unknown>();
    const emptySet = new Set<unknown>();
    return { map: empty, set: emptySet, mapSize: empty.size, setSize: emptySet.size };
  },
};

const m: Module = {
  id: 'fuzz-collection-shapes',
  name: 'Collection Shapes Fuzzer',
  category: 'fuzz',
  description: 'Map/Set key semantics: NaN and -0 collapse under SameValueZero, identity keys stay distinct, LRU re-set order, and empty collections.',
  keywords: ['map', 'set', 'nan', 'negative-zero', 'identity', 'lru', 'fuzz'],
  features: [
    { id: 'fuzz-collection-shapes:nan-map-keys', name: 'NaN map keys', description: 'NaN spellings collapsing into one key in both Map and Set.', kind: 'corpus' },
    { id: 'fuzz-collection-shapes:minuszero-key', name: 'Minus-zero key', description: '0 and -0 as one key with Object.is verdicts recorded.', kind: 'corpus' },
    { id: 'fuzz-collection-shapes:identity-keys', name: 'Identity keys', description: 'Structurally-equal distinct objects, shared references, and self-keyed Maps.', kind: 'corpus' },
    { id: 'fuzz-collection-shapes:empty-collections', name: 'Empty collections', description: 'Fresh, delete-to-empty, and LRU re-set ordering with computed iteration order.', kind: 'corpus' },
    { id: 'fuzz-collection-shapes:case-stats', name: 'Fuzz case tally', description: 'Subscribes to fuzz:case and tallies fired/threw counts for this module\'s corpora into the store.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCorpus(nanKeysCorpus);
    ctx.registerCorpus(minusZeroCorpus);
    ctx.registerCorpus(identityKeysCorpus);
    ctx.registerCorpus(lruEmptyCorpus);
    ctx.on('fuzz:case', (payload) => {
      try {
        const p = payload as { corpus?: string; ok?: boolean };
        if (typeof p.corpus !== 'string' || !p.corpus.startsWith('fuzz-collection-shapes:')) return;
        const stats = ctx.store.get<{ fired: number; threw: number }>('fuzz-collection-shapes:stats') ?? { fired: 0, threw: 0 };
        stats.fired++;
        if (p.ok === false) stats.threw++;
        ctx.store.set('fuzz-collection-shapes:stats', stats);
      } catch {
        // stats bookkeeping must never break the fuzz loop
      }
    });
  },
};

export default m;
