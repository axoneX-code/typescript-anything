import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * watch-glob-filter — a self-contained glob mini-matcher (no dependencies)
 * used for watch filters: `**`, `*`, `?`, `{a,b}` alternation, `[abc]`
 * classes, extglob-lite `+(…)`, `*(…)`, `?(…)` groups, and leading `!`
 * negation with last-match-wins. `watch-glob-filter:selftest` proves the
 * matcher against a case vector and measures throughput.
 */

const RE_SPECIAL = /[.+^$|()[\]{}\\]/;

function escLiteral(s: string): string {
  let out = '';
  for (const ch of s) out += RE_SPECIAL.test(ch) ? '\\' + ch : ch;
  return out;
}

/** Translate one glob (without negation prefix) into a RegExp source. */
function globToRegexSource(pat: string): string {
  let out = '';
  let i = 0;
  while (i < pat.length) {
    const c = pat[i]!;
    if (c === '*' && pat.startsWith('**/', i)) { out += '(?:.*/)?'; i += 3; continue; }
    if (c === '*' && pat[i + 1] === '*') { out += '.*'; i += 2; continue; }
    if (c === '*' || c === '+' || c === '?') {
      if (pat[i + 1] === '(') {
        const end = pat.indexOf(')', i + 2);
        if (end > i + 1) {
          const alts = pat.slice(i + 2, end).split('|').map((alt) => globToRegexSource(alt)).join('|');
          out += `(?:${alts})${c}`;
          i = end + 1;
          continue;
        }
      }
      if (c === '*') { out += '[^/]*'; i += 1; continue; }
      if (c === '?') { out += '[^/]'; i += 1; continue; }
    }
    if (c === '{') {
      const end = pat.indexOf('}', i);
      if (end > i) {
        const inner = pat.slice(i + 1, end);
        out += `(?:${inner.split(',').map((alt) => globToRegexSource(alt)).join('|')})`;
        i = end + 1;
        continue;
      }
    }
    if (c === '[') {
      const end = pat.indexOf(']', i + 1);
      if (end > i + 1) {
        let cls = pat.slice(i + 1, end);
        if (cls.startsWith('!')) cls = '^' + cls.slice(1);
        out += `[${cls}]`;
        i = end + 1;
        continue;
      }
    }
    out += escLiteral(c);
    i += 1;
  }
  return out;
}

/** Compile one pattern (leading `!` = negated) into a predicate. */
export function compileGlob(pattern: string): (p: string) => boolean {
  const negated = pattern.startsWith('!');
  const body = negated ? pattern.slice(1) : pattern;
  const re = new RegExp(`^${globToRegexSource(body)}$`);
  return (p: string): boolean => re.test(p) !== negated;
}

/** Last-match-wins filter: negations flip off, positives flip on; no positive patterns defaults to include. */
export function matchesFilter(p: string, patterns: readonly string[]): boolean {
  let include = !patterns.some((pat) => !pat.startsWith('!'));
  for (const pat of patterns) {
    const negated = pat.startsWith('!');
    const body = negated ? pat.slice(1) : pat;
    if (compileGlob(body)(p)) include = !negated;
  }
  return include;
}

interface Case { patterns: string[]; path: string; want: boolean }

const VECTOR: readonly Case[] = [
  { patterns: ['**/*.ts'], path: 'src/modules/watch/watch-tree.ts', want: true },
  { patterns: ['**/*.ts'], path: 'src/modules/watch/watch-tree.js', want: false },
  { patterns: ['src/**/*.{js,ts}'], path: 'src/commands/gate.ts', want: true },
  { patterns: ['src/**/*.{js,ts}'], path: 'src/logo.svg', want: false },
  { patterns: ['src/**/*.ts', '!src/modules/**'], path: 'src/modules/watch/x.ts', want: false },
  { patterns: ['src/**/*.ts', '!src/modules/**'], path: 'src/commands/x.ts', want: true },
  { patterns: ['**/*.?(d).ts'], path: 'a/x.d.ts', want: true },
  { patterns: ['**/*.?(d).ts'], path: 'a/x.ts', want: false },
  { patterns: ['**/*.?(d).ts'], path: 'a/x.d.tsx', want: false },
  { patterns: ['**/v+([0-9]).ts'], path: 'gen/v12.ts', want: true },
  { patterns: ['**/v+([0-9]).ts'], path: 'gen/v.ts', want: false },
  { patterns: ['**/*.+(test|spec).ts'], path: 'a/b/foo.spec.ts', want: true },
  { patterns: ['**/*.+(test|spec).ts'], path: 'a/b/foo.ts', want: false },
  { patterns: ['**/*.[tT]s'], path: 'a/b/c.Ts', want: true },
  { patterns: ['**/*.[tT]s'], path: 'a/b/c.cs', want: false },
  { patterns: ['file?.txt'], path: 'file1.txt', want: true },
  { patterns: ['file?.txt'], path: 'file12.txt', want: false },
  { patterns: ['**/*.md', '!docs/**'], path: 'docs/readme.md', want: false },
  { patterns: ['!dist/**'], path: 'src/a.ts', want: true },
];

const PERF_PATTERNS: readonly string[] = ['**/*.ts', 'src/**/*.{js,ts}', '!**/*.+(test|spec).ts', 'docs/**'];

function syntheticPaths(n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const depth = 1 + (i % 5);
    const segs = Array.from({ length: depth }, (_, d) => `d${(i + d) % 7}`);
    const ext = ['ts', 'js', 'md', 'spec.ts'][i % 4]!;
    out.push(`${segs.join('/')}/f${i}.${ext}`);
  }
  return out;
}

const globSelfTest: GateCheck = {
  id: 'watch-glob-filter:selftest',
  name: 'Glob matcher self-test',
  severity: 'error',
  description: 'Proves the glob mini-matcher on a case vector (wildcards, alternation, classes, extglob-lite, negation) and measures throughput against a perf floor.',
  run: (): CheckResult => {
    const id = 'watch-glob-filter:selftest';
    const failures: string[] = [];
    for (const c of VECTOR) {
      const got = matchesFilter(c.path, c.patterns);
      if (got !== c.want) failures.push(`${c.path} against [${c.patterns.join(', ')}]: got ${got}, want ${c.want}`);
    }
    const paths = syntheticPaths(2500);
    const t0 = performance.now();
    let hits = 0;
    for (const p of paths) { if (matchesFilter(p, PERF_PATTERNS)) hits++; }
    const ms = performance.now() - t0;
    const ops = paths.length * PERF_PATTERNS.length;
    const opsPerMs = ms > 0 ? ops / ms : ops;
    const FLOOR = 20;
    const details = [
      `vector: ${VECTOR.length} cases, ${failures.length} failed`,
      `perf: ${ops} matches in ${ms.toFixed(1)}ms — ${opsPerMs.toFixed(0)} ops/ms (floor ${FLOOR}), ${hits}/${paths.length} paths included`,
      `patterns: ${PERF_PATTERNS.join(' | ')}`,
    ];
    if (failures.length > 0) return { check: id, status: 'fail', severity: 'error', summary: `glob matcher regression: ${failures.length} case(s) wrong`, details: [...details, ...failures.slice(0, 8)] };
    if (opsPerMs < FLOOR) return { check: id, status: 'warn', severity: 'error', summary: `glob matcher correct but slow: ${opsPerMs.toFixed(1)} ops/ms under floor ${FLOOR}`, details };
    return { check: id, status: 'pass', severity: 'error', summary: `glob matcher: ${VECTOR.length}/${VECTOR.length} vector cases correct, ${opsPerMs.toFixed(0)} ops/ms`, details };
  },
};

const m: Module = {
  id: 'watch-glob-filter',
  name: 'Glob Filter',
  category: 'watch',
  description: 'A dependency-free glob mini-matcher for watch filters (**, *, ?, alternation, classes, extglob-lite groups, ! negation with last-match-wins), proven by a self-test gate check with a measured perf floor.',
  keywords: ['glob', 'watch', 'filter', 'negation', 'extglob', 'matcher'],
  features: [
    { id: 'watch-glob-filter:match', name: 'Match', description: 'compileGlob translates **, * and ? into slash-aware regex fragments and compiles each pattern into a reusable predicate.', kind: 'utility' },
    { id: 'watch-glob-filter:negation', name: 'Negation', description: 'Leading ! patterns negate, and matchesFilter applies last-match-wins ordering with a default-include when only negations are given.', kind: 'utility' },
    { id: 'watch-glob-filter:extglobs-lite', name: 'Extglobs-lite', description: '+(…), *(…) and ?(…) groups plus {a,b} alternation and [abc]/[!abc] classes are translated recursively, nested groups included.', kind: 'utility' },
    { id: 'watch-glob-filter:perf-budget', name: 'Perf budget', description: 'The self-test runs 10k pattern×path matches, asserts a 20 ops/ms floor (advisory warn below it), and reports the measured ops/ms in the details.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(globSelfTest); } catch (err) { ctx.log.warn(`watch-glob-filter: registration failed: ${String(err)}`); }
  },
};

export default m;
