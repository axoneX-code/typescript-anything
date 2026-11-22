import type { Corpus, Module, Rng } from '../../types.js';

/** String length ladder — powers of two plus the awkward small lengths. */
const LADDER: readonly number[] = [0, 1, 2, 4, 8, 16, 32, 64, 128];

/** Value type matrix the grid walks through. */
const TYPES: readonly string[] = ['string', 'number', 'boolean', 'null', 'array', 'object', 'unicode', 'mixed'];

/** Number ladder shared across the grid's numeric cells. */
const NUMBER_LADDER: readonly number[] = [0, -0, 1, -1, 0.5, NaN, Number.MAX_SAFE_INTEGER, Number.EPSILON, -Number.EPSILON];

/** Unicode code points covering Latin, Greek, Hebrew, Devanagari, CJK and emoji. */
const CODE_POINTS: readonly number[] = [0x00e9, 0x0130, 0x03b1, 0x05d0, 0x092f, 0x3042, 0x4e2d, 0x1f680];

function unicodeString(length: number, phase: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCodePoint(CODE_POINTS[(phase + i) % CODE_POINTS.length]!);
  }
  return out;
}

/** Leaf cell generator restricted to the four leaf types of the matrix. */
function leafFor(type: string, rng: Rng, length: number, cell: number): unknown {
  switch (type) {
    case 'string':
      return rng.string(length);
    case 'number':
      return NUMBER_LADDER[cell % NUMBER_LADDER.length]!;
    case 'boolean':
      return cell % 2 === 0;
    default:
      return null;
  }
}

const m: Module = {
  id: 'record-sampling',
  name: 'Structured Sampling Grid',
  category: 'record',
  description: 'Corpus that walks a deterministic grid of string lengths × value types, so recording covers every length-rung/type-cell combination over time.',
  keywords: ['sampling', 'grid', 'ladder', 'matrix', 'corpus'],
  features: [
    { id: 'record-sampling:sampling-grid', name: 'Sampling grid', description: 'Every corpus draw advances one cell of the length × type grid, cycling through the full matrix without repeats until it wraps.', kind: 'corpus' },
    { id: 'record-sampling:length-ladder', name: 'Length ladder', description: 'Sizes walk the 0,1,2,4,8,16,32,64,128 ladder so empty, tiny and long payloads all get sampled.', kind: 'generator' },
    { id: 'record-sampling:type-matrix', name: 'Type matrix', description: 'Types cycle through string, number (with NaN/-0/MAX_SAFE bounds), boolean, null, array, object, unicode and mixed composite cells.', kind: 'generator' },
    { id: 'record-sampling:deterministic-seq', name: 'Deterministic sequence', description: 'Cell order comes from a per-run counter and string contents from the pipeline rng: the same fuzz seed replays the identical sampling sequence.', kind: 'generator' },
  ],
  register(ctx) {
    let cell = 0;
    const corpus: Corpus = {
      id: 'record-sampling',
      name: 'Structured Sampling Grid',
      category: 'record',
      description: 'Grid walk of string lengths × value types (see module record-sampling).',
      generate(rng: Rng): unknown {
        const n = cell++ & 0x7fffffff;
        const length = LADDER[n % LADDER.length]!;
        const type = TYPES[Math.floor(n / LADDER.length) % TYPES.length]!;
        switch (type) {
          case 'string':
            return rng.string(length);
          case 'number':
            return NUMBER_LADDER[n % NUMBER_LADDER.length]!;
          case 'boolean':
            return n % 2 === 0;
          case 'null':
            return null;
          case 'array': {
            const len = Math.min(length, 16);
            const arr: unknown[] = [];
            for (let i = 0; i < len; i++) {
              arr.push(leafFor(TYPES[(n + i) % 4]!, rng, Math.min(length, 8), n + i));
            }
            return arr;
          }
          case 'object': {
            const keys = Math.min(length, 12);
            const obj: Record<string, unknown> = {};
            for (let i = 0; i < keys; i++) {
              obj[`k${i}`] = leafFor(TYPES[(n + i) % 4]!, rng, Math.min(length, 8), n + i);
            }
            return obj;
          }
          case 'unicode':
            return unicodeString(length, n);
          case 'mixed': {
            return {
              s: rng.string(Math.min(length, 16)),
              n: NUMBER_LADDER[n % NUMBER_LADDER.length]!,
              b: n % 3 === 0,
              arr: Array.from({ length: Math.min(Math.floor(length / 4), 8) }, (_, i) =>
                leafFor(TYPES[(n + i) % 4]!, rng, 4, n + i),
              ),
              obj: { deep: { flag: n % 2 === 0, text: unicodeString(Math.min(length, 12), n) } },
            };
          }
          default:
            return null; // unreachable: TYPES is a closed matrix
        }
      },
    };
    ctx.registerCorpus(corpus);
  },
};

export default m;
