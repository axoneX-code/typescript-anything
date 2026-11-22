import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-unicode-bidi — bidirectional-text torture. RLO/LRO overrides that
 * flip rendering without moving bytes, CVE-2021-42574 "trojan source" shapes,
 * directional isolates (LRI/RLI/FSI/PDI), Cyrillic/Greek homoglyph identifier
 * pairs, and numbers spelled across four competing digit systems.
 */

const RLO = '\u202e';
const LRO = '\u202d';
const PDF = '\u202c'; // pop directional formatting — closes RLO/LRO/LRE/RLE
const LRI = '\u2066';
const RLI = '\u2067';
const FSI = '\u2068';
const PDI = '\u2069'; // pop directional isolate
const LRM = '\u200e';
const RLM = '\u200f';
const ALM = '\u061c'; // arabic letter mark
const ARABIC_WORD = '\u0627\u0644\u0639\u0631\u0628\u064a\u0629'; // "العربية"

/** [trojan-spelling, ascii-twin] — byte-different, pixel-identical identifiers. */
const LOOKALIKE_WORDS: ReadonlyArray<readonly [string, string]> = [
  ['\u0430dmin', 'admin'],          // cyrillic а
  ['v\u0430lid\u0430te', 'validate'],
  ['\u0455c\u0440e', 'scope'],     // ѕ c р
  ['\u0441ompute', 'compute'],     // с о
  ['t\u043et\u0430l', 'total'],    // о а
  ['\u0440ass\u0449ord', 'password'],
  ['\u0445yz', 'xyz'],             // х
  ['\u0395rror', 'Error'],         // greek Ε
  ['r\u0435\u0430ct', 'react'],
];

function reverse(text: string): string {
  // Array.from splits surrogate pairs correctly; the bidi marks themselves are BMP.
  return Array.from(text).reverse().join('');
}

const trojanCorpus: Corpus = {
  id: 'fuzz-unicode-bidi:trojan',
  name: 'Trojan-source pairs',
  category: 'unicode',
  description: 'Bidi-flipped comment/string payloads plus homoglyph identifier twins that render identically but compare unequal.',
  generate(rng: Rng): unknown {
    const word = rng.pick(['admin', 'user', 'root', 'system', 'sudo', 'guest'] as const);
    const flipped = reverse(word);
    const mode = rng.int(0, 3);
    if (mode === 0) {
      // CVE-2021-42574 shape: the literal reads "nimda" logically but renders as the flipped word.
      return { kind: 'trojan-literal', source: `access = "${RLO}${flipped}${PDF}";`, displaysAs: word, logical: flipped };
    }
    if (mode === 1) {
      // A comment that visually shows guard code that is not really there.
      const fake = reverse('if (isAdmin) { grant(); }');
      return { kind: 'trojan-comment', source: `/* safe ${RLO}${fake}${PDF} */ const x = 1;`, logicalFragment: fake };
    }
    if (mode === 2) {
      const [lookalike, ascii] = rng.pick(LOOKALIKE_WORDS);
      return { kind: 'homoglyph', lookalike, ascii, equalRaw: lookalike === ascii };
    }
    // Full trojan line: homoglyph identifier + bidi flip in the same source line.
    const [lookalike, ascii] = rng.pick(LOOKALIKE_WORDS);
    return {
      kind: 'trojan-line',
      source: `if (${lookalike} !== '${ascii}') { /* ${RLO}${flipped}${PDF} */ }`,
      displaysAs: word,
      logical: flipped,
    };
  },
};

const isolateCorpus: Corpus = {
  id: 'fuzz-unicode-bidi:isolates',
  name: 'Directional isolates',
  category: 'unicode',
  description: 'LRI/RLI/FSI/PDI nests — balanced, unclosed (swallowing the rest of the line), and stray terminators.',
  generate(rng: Rng): unknown {
    const inner = rng.pick(['123', 'abc', '\u0661\u0662\u0663', 'a1b2'] as const);
    const kind = rng.int(0, 3);
    if (kind === 0) {
      // Three-deep nest: outer isolate, inner isolate, opposite-direction payload, both closed.
      const outer = rng.pick([LRI, FSI] as const);
      const innerOpener = rng.pick([RLI, LRI] as const);
      return outer + innerOpener + inner + PDI + 'tail' + PDI;
    }
    if (kind === 1) {
      // Unclosed isolates swallow every following run — the rest of the line changes direction.
      return rng.pick([LRI, FSI, RLI] as const) + inner + ' trailing';
    }
    if (kind === 2) {
      // Terminator without an opener: a stray PDI mid-string.
      return 'head ' + PDI + inner;
    }
    // Sandwich: LTR isolate wrapping an RTL run, closed around LTR text.
    return LRI + 'latin' + RLI + ARABIC_WORD + PDI + 'latin2' + PDI;
  },
};

const digitCorpus: Corpus = {
  id: 'fuzz-unicode-bidi:digits',
  name: 'Mixed digit systems',
  category: 'unicode',
  description: 'Numbers spelled with Latin, Arabic-Indic (U+0660), Persian (U+06F0), and fullwidth digits — same glyphs, different code points.',
  generate(rng: Rng): unknown {
    const n = rng.int(2, 6);
    const digits: number[] = [];
    let text = '';
    const used = new Set<string>();
    for (let i = 0; i < n; i++) {
      const d = rng.int(0, 9);
      digits.push(d);
      const sys = rng.int(0, 3);
      if (sys === 0) {
        text += String.fromCharCode(48 + d);
        used.add('latin');
      } else if (sys === 1) {
        text += String.fromCharCode(0x0660 + d);
        used.add('arabic-indic');
      } else if (sys === 2) {
        text += String.fromCharCode(0x06f0 + d);
        used.add('persian');
      } else {
        text += String.fromCharCode(0xff10 + d);
        used.add('fullwidth');
      }
    }
    const value = digits.reduce((acc, d) => acc * 10 + d, 0);
    if (rng.bool()) {
      // A bidi mark between digit runs: the number stays one logical token but splits visually.
      const mark = rng.pick([RLM, LRM, ALM] as const);
      const mid = Math.max(1, Math.floor(text.length / 2));
      text = text.slice(0, mid) + mark + text.slice(mid);
    }
    if (rng.bool()) {
      // An LRO around a mixed number forces LTR display of RTL-shaped digits.
      return { text, value, systems: [...used], forced: LRO + text + PDF };
    }
    return { text, value, systems: [...used] };
  },
};

const m: Module = {
  id: 'fuzz-unicode-bidi',
  name: 'Unicode Bidi Fuzzer',
  category: 'fuzz',
  description: 'Bidi-override trojan sources, directional isolates, homoglyph identifier pairs, and mixed-digit-system numbers.',
  keywords: ['bidi', 'unicode', 'trojan-source', 'homoglyph', 'rtl', 'fuzz'],
  features: [
    { id: 'fuzz-unicode-bidi:rtl-override', name: 'RTL override flips', description: 'RLO/LRO + PDF wrapped payloads whose rendering disagrees with their bytes.', kind: 'corpus' },
    { id: 'fuzz-unicode-bidi:trojan-pairs', name: 'Trojan lookalike pairs', description: 'Cyrillic/Greek homoglyph identifiers paired with their ASCII twins and flipped-literal trojans.', kind: 'corpus' },
    { id: 'fuzz-unicode-bidi:isolates', name: 'Directional isolates', description: 'Balanced, unclosed, and stray LRI/RLI/FSI/PDI sequences.', kind: 'corpus' },
    { id: 'fuzz-unicode-bidi:digit-mix', name: 'Mixed digit systems', description: 'One number assembled from Latin, Arabic-Indic, Persian, and fullwidth digits with bidi marks inside.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(trojanCorpus);
    ctx.registerCorpus(isolateCorpus);
    ctx.registerCorpus(digitCorpus);
  },
};

export default m;
