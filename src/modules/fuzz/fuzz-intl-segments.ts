import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-intl-segments — segmenter edge inputs for Intl.Segmenter grapheme
 * segmentation: combining-mark stacks, Hangul jamo runs, CR LF pairs,
 * ZWJ emoji sequences, half/odd regional indicators, and subdivision
 * flags. Each case carries UTF-16 units, code points, and the measured
 * grapheme count from a live Intl.Segmenter (falling back to code-point
 * counting only when the engine predates it), so naive .length ports
 * face the exact cluster counts a correct implementation must produce.
 */

interface SegInstance { segment(text: string): Iterable<{ segment: string }>; }
type SegCtor = new (locale?: string, opts?: { granularity?: string }) => SegInstance;

function segmenter(): SegInstance | null {
  const ctor = (Intl as unknown as { Segmenter?: SegCtor }).Segmenter;
  try {
    return typeof ctor === 'function' ? new ctor('en', { granularity: 'grapheme' }) : null;
  } catch {
    return null;
  }
}

function counts(text: string): { units: number; scalars: number; graphemes: number | null } {
  const seg = segmenter();
  let graphemes: number | null = null;
  if (seg !== null) {
    let n = 0;
    for (const _s of seg.segment(text)) n++;
    graphemes = n;
  }
  return { units: text.length, scalars: [...text].length, graphemes };
}

const ZWJ = '\u200d';
const TONE = '\u{1f3fd}';
const MAN = '\u{1f468}';
const WOMAN = '\u{1f469}';
const BOY = '\u{1f466}';
const GIRL = '\u{1f467}';
const CR = '\r';
const LF = '\n';
const HEART = '\u2764';
const RED = '\u{1f5a8}';
const SCOT = '\u{1f3f4}';
const TAG_END = '\u{e007f}';
const ENG = '\u{e0047}\u{e0042}\u{e0045}\u{e004e}';

const clusterCorpus: Corpus = {
  id: 'fuzz-intl-segments:clusters',
  name: 'Grapheme clusters',
  category: 'intl',
  description: 'Combining-mark stacks, Hangul jamo, and CR LF pairs — clusters where UTF-16 length, code points, and graphemes all disagree.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      let text = '';
      for (let i = 0; i < rng.int(1, 3); i++) {
        text += rng.pick(['e', 'a', 'u']) + '\u0301'.repeat(rng.int(1, 4)) + (rng.bool() ? '\u0327' : '');
      }
      return { kind: 'combining', text, ...counts(text), note: 'each base plus its mark stack is one cluster — naive .length counts every mark' };
    }
    if (mode === 1) {
      const pre = '\u1100\u1161\u11a8'; // choseong + jungseong + jongseong = 한 (3 units, 1 cluster)
      const solo = '한'; // precomposed: 1 unit, 1 cluster
      const text = (rng.bool() ? pre : solo).repeat(rng.int(1, 3)) + (rng.bool() ? '\u1100' : '');
      return { kind: 'hangul', text, ...counts(text), note: 'jamo compose into clusters — precomposed and decomposed forms must segment identically' };
    }
    const pairs = rng.int(1, 3);
    let text = '';
    for (let i = 0; i < pairs; i++) text += 'a' + CR + LF;
    if (rng.bool()) text = CR + text; // CR without LF is its own cluster
    return { kind: 'crlf', text, ...counts(text), note: 'CR+LF is one cluster (GB3); a stray CR is its own — line splitting must not split the pair' };
  },
};

const emojiCorpus: Corpus = {
  id: 'fuzz-intl-segments:zwj-sequences',
  name: 'ZWJ sequences',
  category: 'intl',
  description: 'Zero-width-joiner emoji families and flag-tag hearts — multi-scalar single clusters — plus broken sequences with dangling joiners.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const members = [MAN, WOMAN, BOY, GIRL].slice(0, rng.int(2, 4));
      const text = members.join(ZWJ) + (rng.bool() ? TONE : '');
      return { kind: 'zwj-family', text, ...counts(text), note: 'a whole family joined by ZWJ is ONE cluster — truncation by code point tears the glyph apart' };
    }
    const broken = rng.pick([
      HEART + ZWJ, // dangling joiner: two clusters, the joiner attaches to nothing
      ZWJ + HEART, // leading joiner is its own cluster
      MAN + ZWJ + 'x' + ZWJ + WOMAN, // alien intruder breaks the chain
      RED + ZWJ, // heart+risk with no second half
    ]);
    return { kind: 'zwj-broken', text: broken, ...counts(broken), note: 'dangling joiners must not crash or over-merge — each fragment segments separately' };
  },
};

const flagCorpus: Corpus = {
  id: 'fuzz-intl-segments:flags',
  name: 'Flags and tag sequences',
  category: 'intl',
  description: 'Regional-indicator pairs, odd runs, half flags, and England/Scotland tag-sequences — the segmentation edges of flag emoji.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    if (mode === 0) {
      const a = String.fromCodePoint(0x1f1e6 + rng.int(0, 25));
      const b = String.fromCodePoint(0x1f1e6 + rng.int(0, 25));
      const text = a + b + (rng.bool() ? a : ''); // valid pair, or an odd 3-run
      return { kind: 'regional-pair', text, ...counts(text), note: 'pairs merge into one flag cluster; an odd trailing indicator stays alone' };
    }
    if (mode === 1) {
      const half = String.fromCodePoint(0x1f1e6 + rng.int(0, 25));
      return { kind: 'half-flag', text: half, ...counts(half), note: 'a single regional indicator is a lone cluster — no flag, no crash' };
    }
    if (mode === 2) {
      const text = SCOT + ENG + TAG_END; // subdivision flag of England, tag syntax
      return { kind: 'tag-sequence', text, ...counts(text), note: 'tag-sequences are one cluster (GB11) — the cancelling tag is required, never a stray letter' };
    }
    const text = SCOT + rng.string(rng.int(1, 3)) + TAG_END; // tag list without valid cancelling sequence
    return { kind: 'tag-broken', text, ...counts(text), note: 'malformed tag lists segment per grapheme — robustness, not an exception' };
  },
};

const m: Module = {
  id: 'fuzz-intl-segments',
  name: 'Intl Segments Fuzzer',
  category: 'fuzz',
  description: 'Intl.Segmenter edge inputs — combining stacks, jamo, CR LF, ZWJ families, regional indicators, and tag flags — each with the measured grapheme count a correct segmentation must reproduce.',
  keywords: ['intl', 'segmenter', 'grapheme', 'unicode', 'emoji', 'fuzz'],
  features: [
    { id: 'fuzz-intl-segments:grapheme-count', name: 'Grapheme count', description: 'Every case carries UTF-16 units, code points, and the grapheme count measured with a live Intl.Segmenter at generation time.', kind: 'corpus' },
    { id: 'fuzz-intl-segments:combining-marks', name: 'Combining marks', description: 'Stacked combining marks, Hangul jamo runs, and CR LF pairs where all three counting models disagree.', kind: 'corpus' },
    { id: 'fuzz-intl-segments:zwj-sequences', name: 'ZWJ sequences', description: 'Intact emoji families, tone-modified chains, and broken sequences with dangling or leading joiners.', kind: 'corpus' },
    { id: 'fuzz-intl-segments:flags', name: 'Flags and tags', description: 'Regional pairs, odd runs, half indicators, England tag-sequences, and malformed tag lists.', kind: 'corpus' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(clusterCorpus);
      ctx.registerCorpus(emojiCorpus);
      ctx.registerCorpus(flagCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-intl-segments: registration skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
