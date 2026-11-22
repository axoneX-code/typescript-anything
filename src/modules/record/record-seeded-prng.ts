import type { Corpus, Module, Rng } from '../../types.js';

/**
 * xorshift32, re-implemented locally so the generated structures depend ONLY
 * on the seed derived from the pipeline rng — never on ambient randomness.
 */
function makeXorshift32(seed: number): () => number {
  let x = (seed >>> 0) || 0x9e3779b9;
  return () => {
    x = (x ^ (x << 13)) >>> 0;
    x = (x ^ (x >>> 17)) >>> 0;
    x = (x ^ (x << 5)) >>> 0;
    return x;
  };
}

function nextFloat(next: () => number): number {
  return next() / 4294967296;
}

function randInt(next: () => number, min: number, max: number): number {
  return min + Math.floor(nextFloat(next) * (max - min + 1));
}

function asciiString(next: () => number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) out += String.fromCharCode(32 + (next() % 95));
  return out;
}

function isPlainObjectValue(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Random JSON-ish structure: numbers, strings, booleans, null, arrays, objects. */
function buildShape(next: () => number, depth: number, maxDepth: number): unknown {
  const roll = nextFloat(next);
  if (depth >= maxDepth || roll < 0.34) {
    const leaf = nextFloat(next);
    if (leaf < 0.08) return -0; // negative zero: distinct from 0 under Object.is
    if (leaf < 0.5) return randInt(next, -1000, 1000);
    if (leaf < 0.65) return Number((nextFloat(next) * 1e6 - 5e5).toFixed(6));
    if (leaf < 0.75) return true;
    if (leaf < 0.85) return false;
    if (leaf < 0.9) return null;
    return asciiString(next, randInt(next, 0, 24));
  }
  if (roll < 0.67) {
    const len = randInt(next, 0, 6);
    const arr: unknown[] = [];
    for (let i = 0; i < len; i++) arr.push(buildShape(next, depth + 1, maxDepth));
    return arr;
  }
  const keys = randInt(next, 0, 4);
  const obj: Record<string, unknown> = {};
  for (let i = 0; i < keys; i++) obj[`f${i}`] = buildShape(next, depth + 1, maxDepth);
  return obj;
}

const m: Module = {
  id: 'record-seeded-prng',
  name: 'Seeded PRNG Structures',
  category: 'record',
  description: 'Corpus deriving a private xorshift32 seed from the pipeline rng and generating random JSON-ish structures (numbers, strings, arrays, objects) that are fully reproducible per seed.',
  keywords: ['prng', 'xorshift', 'seed', 'json', 'reproducible'],
  features: [
    { id: 'record-seeded-prng:xorshift-gen', name: 'Xorshift generator', description: 'A local xorshift32 implementation (no ambient Math.random) drives every draw after a seed is derived from the pipeline rng.', kind: 'generator' },
    { id: 'record-seeded-prng:json-shapes', name: 'JSON shapes', description: 'Generates nested JSON-serializable structures — numbers, strings, booleans, null, arrays and objects — to depth 3 with bounded widths.', kind: 'generator' },
    { id: 'record-seeded-prng:reproducible-seed', name: 'Reproducible seed', description: 'The derived uint32 seed is embedded as $prngSeed on object-shaped outputs, so any recorded case carries the exact seed needed to regenerate its family.', kind: 'generator' },
    { id: 'record-seeded-prng:negative-zeros', name: 'Negative zeros', description: 'Roughly 8% of numeric leaves are -0 (Object.is-distinct from 0), exercising minus-zero-sensitive codecs and diff rules.', kind: 'generator' },
  ],
  register(ctx) {
    const corpus: Corpus = {
      id: 'record-seeded-prng',
      name: 'Seeded PRNG Structures',
      category: 'record',
      description: 'Deterministic random JSON-ish structures from a locally seeded xorshift32 (see module record-seeded-prng).',
      generate(rng: Rng): unknown {
        const seed = Math.floor(rng() * 4294967295) >>> 0;
        const next = makeXorshift32(seed);
        const value = buildShape(next, 0, 3);
        if (isPlainObjectValue(value)) value['$prngSeed'] = seed;
        return value;
      },
    };
    ctx.registerCorpus(corpus);
  },
};

export default m;
