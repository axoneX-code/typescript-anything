import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-regex-features — modern RegExp feature payloads. v-flag set operations
 * (subtraction, intersection, \\q literal alternatives), Unicode property
 * escapes with the u flag, named groups (including duplicate names across
 * alternatives), unbounded lookbehind (a JS specialty), and sticky lastIndex
 * semantics. Patterns and candidates are assembled, never executed here.
 */

const V_SETS: ReadonlyArray<readonly [string, string, string]> = [
  ['[\\p{ASCII}--[a-z]]', 'A', 'v-flag subtraction; under u the same source degrades to a flat literal class'],
  ['[\\p{L}&&\\p{Lu}]', '\u00c1', 'v-flag intersection of letters and uppercase'],
  ['[[a-c]--[b]]', 'a', 'nested class subtraction'],
  ['[\\p{RGI_Emoji}--\\p{RGI_Emoji_Flag}]', '\u{1F600}', 'sequence properties exist only under v'],
  ['[\\q{abc|d}]', 'abc', 'literal string alternatives — v-flag only'],
  ['[\\q{red|green}]', 'red', 'another \\q alternation'],
];

const PROPERTIES: ReadonlyArray<readonly [string, string]> = [
  ['\\p{Script=Han}', '\u6f22'],
  ['\\p{Script=Greek}', '\u03a3'],
  ['\\p{Script=Arabic}', '\u0645'],
  ['\\p{General_Category=Nd}', '\u0665'],
  ['\\P{L}', '5'],
  ['\\p{Alphabetic}', '\u00e9'],
  ['\\p{Emoji}', '\u2764'],
];

const NAMED_GROUPS: ReadonlyArray<readonly [string, string]> = [
  ['(?<year>\\d{4})-(?<month>\\d{2})-(?<day>\\d{2})', '2023-01-05'],
  ['(?<word>\\w+)\\k<word>', 'abab'],
  ['(?<k>a)|(?<k>b)', 'b'],
  ['(?<a>x)?(?<b>y)?\\k<a>', 'xx'],
  ['(?<open>\\().*?(?<close>\\))', '(mid)'],
];

const LOOKBEHINDS: ReadonlyArray<readonly [string, string, string]> = [
  ['(?<=\\d{3})[a-z]+', '123abc', 'fixed-length lookbehind — broadly supported'],
  ['(?<=\\d+)\\.', '123.45', 'unbounded lookbehind — a JS specialty'],
  ['(?<!@)\\w+', '@abc', 'negative lookbehind rejecting a prefix'],
  ['(?<=^\\d{3}-)\\d{4}', '555-1234', 'anchored lookbehind mid-string'],
  ['(?<=\\d{0,3})x', '12x', 'quantified lookbehind bounds'],
];

const STICKY_TEXT = 'foo bar baz';
const STICKY_PATTERNS = ['o', 'bar', 'a+', '\\w+'] as const;

const vFlagCorpus: Corpus = {
  id: 'fuzz-regex-features:v-sets',
  name: 'v-flag set operations',
  category: 'regex',
  description: 'Set subtraction, intersection, and \\q literal alternatives that only compile under the v flag.',
  generate(rng: Rng): unknown {
    const [pattern, candidate, note] = rng.pick(V_SETS);
    if (rng.bool()) {
      // The same source under u: silently different semantics instead of an error.
      return { pattern, flags: 'u', candidate, note: `${note}; under u the divergence is the trap` };
    }
    return { pattern, flags: 'v', candidate, note };
  },
};

const propertyGroupsCorpus: Corpus = {
  id: 'fuzz-regex-features:properties-groups',
  name: 'Property escapes and named groups',
  category: 'regex',
  description: 'u-flag property escapes by script and category, named groups, named backrefs, and duplicate names across alternatives.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const [pattern, candidate] = rng.pick(PROPERTIES);
      return { pattern, flags: 'u', candidate, note: 'property escapes require the u flag' };
    }
    const [pattern, candidate] = rng.pick(NAMED_GROUPS);
    return { pattern, flags: 'u', candidate, note: 'named groups, named backrefs, duplicate names across alternatives' };
  },
};

const lookbehindStickyCorpus: Corpus = {
  id: 'fuzz-regex-features:lookbehind-sticky',
  name: 'Variable lookbehind and sticky',
  category: 'regex',
  description: 'Unbounded lookbehind, negative lookbehind, and sticky patterns with lastIndex pinned mid-string.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const [pattern, candidate, note] = rng.pick(LOOKBEHINDS);
      return { pattern, flags: '', candidate, note };
    }
    // Sticky: lastIndex pins the only matchable position; a failed exec resets lastIndex to 0.
    const idx = rng.int(0, STICKY_TEXT.length - 1);
    return {
      pattern: rng.pick(STICKY_PATTERNS),
      flags: 'y',
      lastIndex: idx,
      candidate: STICKY_TEXT,
      note: 'y-anchored match at lastIndex only; a failed exec resets lastIndex to 0',
    };
  },
};

const m: Module = {
  id: 'fuzz-regex-features',
  name: 'Regex Feature Fuzzer',
  category: 'fuzz',
  description: 'v-flag set operations, Unicode property escapes, named groups, unbounded lookbehind, and sticky lastIndex payloads.',
  keywords: ['regex', 'v-flag', 'unicode-properties', 'lookbehind', 'sticky', 'fuzz'],
  features: [
    { id: 'fuzz-regex-features:v-flag-sets', name: 'v-flag sets', description: 'Subtraction, intersection, and \\q literal alternatives under v vs u.', kind: 'corpus' },
    { id: 'fuzz-regex-features:property-escapes', name: 'Property escapes', description: '\\p{Script=…} and category escapes with u-flag candidates.', kind: 'corpus' },
    { id: 'fuzz-regex-features:named-groups', name: 'Named groups', description: 'Named groups, \\k backrefs, and duplicate names across alternatives.', kind: 'corpus' },
    { id: 'fuzz-regex-features:variable-lookbehind', name: 'Variable lookbehind', description: 'Unbounded and quantified lookbehind plus sticky lastIndex pinning.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(vFlagCorpus);
    ctx.registerCorpus(propertyGroupsCorpus);
    ctx.registerCorpus(lookbehindStickyCorpus);
  },
};

export default m;
