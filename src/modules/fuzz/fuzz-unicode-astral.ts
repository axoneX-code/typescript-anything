import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-unicode-astral — astral-plane (U+10000..U+10FFFF) torture strings.
 * ZWJ emoji families, skin-tone modifiers, regional-indicator flags, CJK
 * extension B/C ideographs, and unpaired UTF-16 surrogates. For every payload
 * the UTF-16 unit count, the code-point count, and the grapheme-cluster count
 * disagree — which is exactly where naive `.length` / `charAt` / `slice` ports fail.
 */

const ZWJ = '\u200d';
/** U+1F3FB..U+1F3FF — skin-tone modifiers, light through dark. */
const TONES = ['\u{1f3fb}', '\u{1f3fc}', '\u{1f3fd}', '\u{1f3fe}', '\u{1f3ff}'] as const;
/** 👨 U+1F468, 👩 U+1F469, 👧 U+1F467, 👦 U+1F466 — the family members. */
const PEOPLE = ['\u{1f468}', '\u{1f469}', '\u{1f467}', '\u{1f466}'] as const;
/** Emoji bases that legally accept a skin-tone modifier. */
const TONE_BASES = ['\u{1f44d}', '\u{1f44b}', '\u{1f91d}', '\u{1f64f}', '\u{1f9d1}'] as const;
/** Regional-indicator pairs that form real flags. */
const FLAG_PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  ['\u{1f1f9}', '\u{1f1f7}', 'TR'],
  ['\u{1f1fa}', '\u{1f1f8}', 'US'],
  ['\u{1f1e9}', '\u{1f1ea}', 'DE'],
  ['\u{1f1ef}', '\u{1f1f5}', 'JP'],
  ['\u{1f1e8}', '\u{1f1ed}', 'CH'],
  ['\u{1f1f0}', '\u{1f1f7}', 'KR'],
];
const REGIONALS = ['\u{1f1e6}', '\u{1f1e9}', '\u{1f1f0}', '\u{1f1f7}', '\u{1f1ff}'] as const;
const LONE_SURROGATES = [0xd800, 0xdbff, 0xdc00, 0xdfff] as const;
/** CJK Extension B (U+20000..U+2A6DF) and Extension C (U+2A700..U+2B73F). */
const CJK_RANGES = [[0x20000, 0x2a6df], [0x2a700, 0x2b73f]] as const;

function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

function counts(text: string): { scalars: number; units: number; zwj: number } {
  let zwj = 0;
  for (const ch of text) if (ch === ZWJ) zwj++;
  return { scalars: [...text].length, units: text.length, zwj };
}

const zwjCorpus: Corpus = {
  id: 'fuzz-unicode-astral:zwj',
  name: 'ZWJ emoji sequences',
  category: 'unicode',
  description: 'Family emoji joined by zero-width joiners — intact, tone-modified, broken (joiner dropped), and reversed.',
  generate(rng: Rng): unknown {
    const members = shuffle(PEOPLE, rng).slice(0, rng.int(2, PEOPLE.length));
    if (rng.bool()) {
      // Joined: every member costs 2 UTF-16 units plus one ZWJ between each — 11 units for the full family.
      let text = '';
      for (const member of members) {
        if (text) text += ZWJ;
        text += member + (rng.bool() ? rng.pick(TONES) : '');
      }
      return { text, joined: true, ...counts(text) };
    }
    if (rng.bool()) {
      // Broken: the joiner is dropped, so one intended cluster becomes N clusters.
      let text = '';
      for (const member of members) text += member;
      return { text, joined: false, clusters: members.length, ...counts(text) };
    }
    // Reversed: same glyphs, opposite member order — byte-different, visually similar.
    const text = members.reverse().join(ZWJ);
    return { text, joined: true, reversed: true, ...counts(text) };
  },
};

const skinFlagCorpus: Corpus = {
  id: 'fuzz-unicode-astral:skin-flags',
  name: 'Skin tones and flag pairs',
  category: 'unicode',
  description: 'Skin-tone modifiers on astral bases, whole/half regional-indicator flags, and invalid flag soups.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) {
      // A modifier is its own astral code point: 👍🏽 is 4 UTF-16 units, 2 scalars, 1 grapheme.
      let text = '';
      const n = rng.int(1, 4);
      for (let i = 0; i < n; i++) text += rng.pick(TONE_BASES) + rng.pick(TONES);
      return { text, ...counts(text) };
    }
    if (mode === 1) {
      // The modifier binds to one member inside a ZWJ chain, not to the chain as a whole.
      let text = '';
      for (const member of shuffle(PEOPLE, rng)) {
        if (text) text += ZWJ;
        text += member + (rng.bool() ? rng.pick(TONES) : '');
      }
      return text;
    }
    if (mode === 2) {
      const [first, second, tag] = rng.pick(FLAG_PAIRS);
      if (rng.bool()) {
        return { text: first + second, tag, ...counts(first + second) }; // whole flag: 4 units, 2 scalars, 1 grapheme
      }
      return { text: first, tag, halfFlag: true, ...counts(first) }; // half flag renders as a bare regional indicator
    }
    // Invalid soup: a regional pair with a ZWJ inside, and/or a meaningless tone after a flag.
    const a = rng.pick(REGIONALS);
    const b = rng.pick(REGIONALS);
    let text = rng.bool() ? a + ZWJ + b : a + b;
    if (rng.bool()) text += rng.pick(TONES);
    return { text, invalid: true, ...counts(text) };
  },
};

const astralSurrogateCorpus: Corpus = {
  id: 'fuzz-unicode-astral:astral-surrogates',
  name: 'Astral CJK and lone surrogates',
  category: 'unicode',
  description: 'Plane-2 CJK ideographs, astral chars at string edges, and unpaired surrogate code units.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) {
      const [lo, hi] = rng.pick(CJK_RANGES);
      let text = '';
      for (let i = 0; i < rng.int(1, 6); i++) text += String.fromCodePoint(rng.int(lo, hi));
      return { text, plane: 2, ...counts(text) };
    }
    if (mode === 1) {
      // Lone surrogates are invalid Unicode scalars: encodeURIComponent throws, UTF-8 transcoding replaces them.
      let text = '';
      for (let i = 0; i < rng.int(2, 5); i++) {
        text += String.fromCharCode(rng.pick(LONE_SURROGATES));
        if (rng.bool()) text += rng.string(rng.int(1, 3));
      }
      return text;
    }
    if (mode === 2) {
      const astral = String.fromCodePoint(rng.int(CJK_RANGES[0][0], CJK_RANGES[1][1]));
      return astral + rng.string(rng.int(1, 4)) + astral;
    }
    // The two halves of U+1F600 (😀) split by a plain character — they can never recombine.
    return String.fromCharCode(0xd83d) + 'x' + String.fromCharCode(0xde00);
  },
};

const m: Module = {
  id: 'fuzz-unicode-astral',
  name: 'Unicode Astral Fuzzer',
  category: 'fuzz',
  description: 'Astral-plane torture strings: ZWJ emoji families, skin-tone modifiers, flag pairs, CJK ext-B, and unpaired surrogates.',
  keywords: ['unicode', 'astral', 'emoji', 'zwj', 'surrogate', 'fuzz'],
  features: [
    { id: 'fuzz-unicode-astral:zwj-sequences', name: 'ZWJ sequences', description: 'Intact, tone-modified, broken, and reversed zero-width-joiner emoji families.', kind: 'corpus' },
    { id: 'fuzz-unicode-astral:skin-tones', name: 'Skin-tone modifiers', description: 'U+1F3FB..U+1F3FF modifiers on standalone bases and inside ZWJ chains.', kind: 'corpus' },
    { id: 'fuzz-unicode-astral:flag-pairs', name: 'Regional flag pairs', description: 'Whole flags, half flags, and invalid regional-indicator soups with stray modifiers.', kind: 'corpus' },
    { id: 'fuzz-unicode-astral:astral-cjk', name: 'Astral CJK ext-B/C', description: 'Plane-2 ideographs whose UTF-16 length doubles their code-point count.', kind: 'corpus' },
    { id: 'fuzz-unicode-astral:lone-surrogates', name: 'Unpaired surrogates', description: 'Lone high/low surrogates and pair halves split by plain characters.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(zwjCorpus);
    ctx.registerCorpus(skinFlagCorpus);
    ctx.registerCorpus(astralSurrogateCorpus);
  },
};

export default m;
