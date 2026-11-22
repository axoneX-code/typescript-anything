import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-string-lengths — length-edge strings. Empty and single-unit strings,
 * combining pairs versus their precomposed twins (À vs A+U+0300, Hangul
 * precomposed versus jamo decomposed), surrogate pairs at every edge and
 * their raw 1-unit halves, long strings capped below 100k whose astral
 * content splits unit count from code-point count, and all-zero-width strings.
 */

const COMBINING = ['\u0300', '\u0301', '\u0308', '\u0327'] as const;
const ASTRAL = ['\u{1D400}', '\u{1F600}', '\u{20000}', '\u{2A700}'] as const;
const ZERO_WIDTH = ['\u200b', '\u200c', '\u200d', '\ufeff', '\u2060'] as const;
/** [precomposed, decomposed] pairs. */
const NFC_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['\u00c0', 'A\u0300'], // À
  ['\u00e9', 'e\u0301'], // é
  ['\u00f6', 'o\u0308'], // ö
  ['\u00f1', 'n\u0303'], // ñ
  ['\u00e5', 'a\u030a'], // å
  ['\u00e7', 'c\u0327'], // ç
  ['\uac01', '\u1100\u1161\u11a8'], // 각 — Hangul syllable vs three jamo
];

const edgesCorpus: Corpus = {
  id: 'fuzz-string-lengths:edges',
  name: 'Empty, single, and combining',
  category: 'string',
  description: "'' and single chars, base-plus-mark pairs, and strings of only combining marks with no base at all.",
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) return ''; // empty: falsy to none, splits into ['']
    if (mode === 1) {
      const base = String.fromCharCode(rng.int(65, 122));
      return { single: base, pair: base + rng.pick(COMBINING) };
    }
    if (mode === 2) {
      // Lone combining marks: no base, still full strings with nonzero length.
      let text = '';
      for (let i = 0; i < rng.int(2, 5); i++) text += rng.pick(COMBINING);
      return text;
    }
    // High surrogate at the end / low surrogate at the start.
    const body = rng.string(rng.int(1, 4));
    return rng.bool() ? body + String.fromCharCode(0xd800) : String.fromCharCode(0xdc00) + body;
  },
};

const surrogateEdgesCorpus: Corpus = {
  id: 'fuzz-string-lengths:surrogates',
  name: 'Surrogate pair edges',
  category: 'string',
  description: 'Astral chars at string edges, their raw high/low halves as 1-unit strings, and pairs broken by an inserted character.',
  generate(rng: Rng): unknown {
    const ch = rng.pick(ASTRAL);
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Astral char at both edges with BMP text in the middle.
      return ch + rng.string(rng.int(1, 3)) + ch;
    }
    if (mode === 1) {
      // The two halves as real 1-unit strings — join reconstitutes the astral char.
      const halves = [ch.slice(0, 1), ch.slice(1)];
      return { whole: ch, halves, halvesRejoin: halves.join('') === ch, wholeLength: ch.length, halfLengths: halves.map((h) => h.length) };
    }
    // Pair broken by an inserted char: the halves never recombine.
    return ch.slice(0, 1) + 'x' + ch.slice(1);
  },
};

const longCorpus: Corpus = {
  id: 'fuzz-string-lengths:long',
  name: 'Long and zero-width strings',
  category: 'string',
  description: 'Repetitions capped below 100k where units equal twice the code points, zero-width-only strings, and ASCII bulk with one astral stowaway.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Astral pattern repeated: units = 2 x scalars.
      const unit = rng.pick(ASTRAL) + rng.pick(['a', 'b', ''] as const);
      const n = rng.int(500, 25000);
      const text = unit.repeat(n);
      return { text, units: text.length, scalars: [...text].length };
    }
    if (mode === 1) {
      // Zero-width-only: huge length, zero visible width.
      const zw = rng.pick(ZERO_WIDTH);
      return zw.repeat(rng.int(200, 20000));
    }
    // ASCII bulk with a single astral stowaway at a random position.
    const n = rng.int(1000, 20000);
    const cut = rng.int(0, n);
    return 'a'.repeat(n).slice(0, cut) + '\u{1F600}' + 'a'.repeat(n).slice(cut);
  },
};

const normalizationCorpus: Corpus = {
  id: 'fuzz-string-lengths:nfc',
  name: 'Precomposed vs decomposed',
  category: 'string',
  description: 'À vs A+U+0300 and Hangul precomposed vs jamo: raw inequality, NFC/NFD equality, and interleaved soup.',
  generate(rng: Rng): unknown {
    const [pre, decomp] = rng.pick(NFC_PAIRS);
    if (rng.bool()) {
      return {
        precomposed: pre,
        decomposed: decomp,
        equalRaw: pre === decomp,
        nfcEqual: pre.normalize('NFC') === decomp.normalize('NFC'),
        nfdEqual: pre.normalize('NFD') === decomp.normalize('NFD'),
        unitCounts: [pre.length, decomp.length],
      };
    }
    // Interleaved soup: the same text in two spellings inside one string.
    const sep = rng.pick([' ', '/', ''] as const);
    return pre + sep + decomp + sep + pre + rng.pick([decomp, pre]);
  },
};

const m: Module = {
  id: 'fuzz-string-lengths',
  name: 'String Lengths Fuzzer',
  category: 'fuzz',
  description: 'Empty/single/combining edges, surrogate halves, long astral strings, zero-width-only strings, and precomposed-vs-decomposed pairs.',
  keywords: ['string', 'length', 'surrogate', 'normalization', 'combining', 'fuzz'],
  features: [
    { id: 'fuzz-string-lengths:empty-and-single', name: 'Empty and single', description: "'' plus single chars versus base+mark pairs versus mark-only strings.", kind: 'corpus' },
    { id: 'fuzz-string-lengths:surrogate-edges', name: 'Surrogate edges', description: 'Astral chars at edges, raw halves, and pairs broken by inserted characters.', kind: 'corpus' },
    { id: 'fuzz-string-lengths:long-strings', name: 'Long strings', description: 'Capped repetitions, zero-width-only strings, and ASCII bulk with astral stowaways.', kind: 'corpus' },
    { id: 'fuzz-string-lengths:precomposed-vs-decomposed', name: 'Precomposed vs decomposed', description: 'Latin and Hangul pairs with raw/NFC/NFD equality verdicts and unit counts.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(edgesCorpus);
    ctx.registerCorpus(surrogateEdgesCorpus);
    ctx.registerCorpus(longCorpus);
    ctx.registerCorpus(normalizationCorpus);
  },
};

export default m;
