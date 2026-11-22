import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-regex-traps — regex sources that only hurt at compile or match time.
 * Nested quantifiers (the (a+)+$ family), lookahead ladders, backreferences
 * over alternations that only re-match the chosen branch, and unmatched groups
 * whose \1 matches empty. SAFETY: this corpus only BUILDS patterns — every
 * candidate string is capped at 24 characters so a unit that executes them
 * cannot trigger exponential backtracking beyond the harness timeout.
 */

const MAX_CANDIDATE = 24;

/** [pattern, filler char, why it hurts]. */
const BOMBS: ReadonlyArray<readonly [string, string, string]> = [
  ['(a+)+$', 'a', 'nested quantifiers over one span — the classic exponential blowup'],
  ['(a|a)+$', 'a', 'two identical alternation paths double the search tree'],
  ['(x+x+)+y', 'x', 'stacked nested quantifiers'],
  ['(a*)*b', 'a', 'star over star can match empty at every step'],
  ['.*.*.*b', 'c', 'three greedy dots before a failing tail'],
  ['([a-z]+)@([a-z]+)$', 'z', 'repeated classes with anchor backtracking pressure'],
];

/** [pattern, filler char, why it hurts]. */
const LOOKAHEADS: ReadonlyArray<readonly [string, string, string]> = [
  ['(?=.*x)a+', 'a', 'nested lookahead forces a full scan before any consumption'],
  ['(?!.*x)^.', 'b', 'negative lookahead anchored at start'],
  ['(?=a)(?!ab)a', 'a', 'intersection-style lookahead pair'],
  ['a(?!$)', 'a', 'every match must not be at the end'],
  ['(?!(a))b', 'b', 'the capture group inside the failing lookahead never participates'],
  ['(?=a|ab)a', 'a', 'ordered alternation inside a lookahead'],
];

/** [pattern, candidates, why it hurts]. */
const BACKREFS: ReadonlyArray<readonly [string, string[], string]> = [
  ['(a|b)\\1', ['aa', 'bb', 'ab', 'ba'], 'the backreference re-matches only the chosen alternative'],
  ['(a)|(b)\\2', ['a', 'bb'], 'group 2 may not participate; \\2 then matches the empty string'],
  ['(?:(a)|b)\\1', ['aa', 'b'], 'an unmatched group makes the backreference empty'],
  ['(a)(b)\\2\\1', ['abba'], 'reversed backreference order'],
  ['\\1(a)', ['a'], 'a backreference to a group that has not run yet still compiles in JS'],
  ['(a*)\\1', ['aaaa', ''], 'a group that matched empty makes the backreference empty too'],
];

function cap(text: string): string {
  return text.length > MAX_CANDIDATE ? text.slice(0, MAX_CANDIDATE) : text;
}

const backtrackingCorpus: Corpus = {
  id: 'fuzz-regex-traps:backtracking',
  name: 'Nested quantifier bombs',
  category: 'regex',
  description: 'Catastrophic-backtracking patterns with short, capped candidates — never executed here, only assembled.',
  generate(rng: Rng): unknown {
    const [pattern, filler, note] = rng.pick(BOMBS);
    const n = rng.int(4, 10); // deliberately short: the guard keeps the corpus safe to execute
    const candidate = cap(filler.repeat(n) + rng.pick(['b', 'c', 'z', ''] as const));
    return {
      pattern,
      flags: '',
      candidate,
      candidateLength: candidate.length,
      guarded: true,
      maxSafeLength: MAX_CANDIDATE,
      note,
    };
  },
};

const lookaheadCorpus: Corpus = {
  id: 'fuzz-regex-traps:lookahead',
  name: 'Lookahead ladders',
  category: 'regex',
  description: 'Chained positive and negative lookaheads, including captures that only exist inside failing assertions.',
  generate(rng: Rng): unknown {
    const [pattern, filler, note] = rng.pick(LOOKAHEADS);
    const candidate = cap(filler.repeat(rng.int(1, 8)) + rng.pick(['', 'x', 'b', 'ab'] as const));
    return { pattern, flags: '', candidate, candidateLength: candidate.length, maxSafeLength: MAX_CANDIDATE, note };
  },
};

const backrefCorpus: Corpus = {
  id: 'fuzz-regex-traps:backref',
  name: 'Backreference alternation',
  category: 'regex',
  description: 'Backreferences over alternations and unmatched groups — matches the empty string when the group never ran.',
  generate(rng: Rng): unknown {
    const [pattern, candidates, note] = rng.pick(BACKREFS);
    const candidate = cap(rng.pick(candidates));
    return { pattern, flags: '', candidate, candidateLength: candidate.length, maxSafeLength: MAX_CANDIDATE, note };
  },
};

const m: Module = {
  id: 'fuzz-regex-traps',
  name: 'Regex Trap Fuzzer',
  category: 'fuzz',
  description: 'Catastrophic-backtracking sources, lookahead ladders, and alternation backreferences — assembled only, never executed on long inputs.',
  keywords: ['regex', 'backtracking', 'lookahead', 'backreference', 'redos', 'fuzz'],
  features: [
    { id: 'fuzz-regex-traps:nested-quantifiers', name: 'Nested quantifiers', description: '(a+)+$-class patterns with capped short candidates.', kind: 'corpus' },
    { id: 'fuzz-regex-traps:lookahead-traps', name: 'Lookahead traps', description: 'Chained (?=)/(?!) assertions with non-participating captures.', kind: 'corpus' },
    { id: 'fuzz-regex-traps:backreference-alternation', name: 'Backreference alternation', description: '\\1 over (a|b) and unmatched-group shapes that match empty.', kind: 'corpus' },
    { id: 'fuzz-regex-traps:input-length-guard', name: 'Input length guard', description: 'Every candidate is hard-capped at 24 characters so executing units stay inside the timeout.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCorpus(backtrackingCorpus);
    ctx.registerCorpus(lookaheadCorpus);
    ctx.registerCorpus(backrefCorpus);
  },
};

export default m;
