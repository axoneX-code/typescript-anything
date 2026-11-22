import type { DiffRule, Module, Rng } from '../../types.js';

/**
 * Semantic comment/whitespace tolerance for code-shaped strings.
 *
 * Two strings are treated as equal when, after stripping block and line
 * comments (with string literals protected) and folding whitespace runs,
 * the remaining code matches — and ONLY when all of these conservative gates
 * pass:
 *
 * - code-shape-guard: both strings must look like code (keyword tokens or
 *   structural punctuation density);
 * - conservative-gate: at least one side must actually contain a comment
 *   marker — plain whitespace reformatting without comments is left to the
 *   core string comparison;
 * - literal safety: the sequence of string-literal contents must be identical
 *   on both sides, so comment stripping can never swallow a content change.
 *
 * The intended use is comparing source-code-ish outputs (generated code,
 * formatted snapshots). Stripping is only applied to code-shaped strings:
 * prose that merely contains "//" (URLs! "https://x") does not pass the
 * code-shape heuristic, so it is never stripped.
 *
 * Documented conservative boundaries: token spacing (`x = 1` vs `x=1`) and
 * whitespace-only reformatting WITHOUT any comment marker are deliberately
 * NOT tolerated — they fall through to the core string comparison. Residual
 * risk: comment placement that changes automatic-semicolon-insertion (a
 * comment introducing a line break after `return`) can compare equal although
 * the programs differ; the gates reduce, not eliminate, that risk.
 */

const CODE_KEYWORD =
  /\b(?:function|const|let|var|return|if|else|for|while|class|import|export|new|await|async|yield|switch|case|default|try|catch|finally|throw|typeof|instanceof)\b/;

interface Strip {
  out: string;
  line: number;
  block: number;
}

function looksLikeCode(s: string): boolean {
  if (s.length === 0 || s.length > 4096) return false;
  if (CODE_KEYWORD.test(s)) return true;
  const structural = (s.match(/[{};()=]/g) ?? []).length;
  const quoted = (s.match(/["'`]/g) ?? []).length;
  return structural >= 3 && quoted <= structural * 2;
}

function hasCommentMarker(s: string): boolean {
  return s.includes('//') || s.includes('/*');
}

function stripComments(src: string): Strip {
  let out = '';
  let line = 0;
  let block = 0;
  let i = 0;
  let quote: string | null = null;
  while (i < src.length) {
    const c = src[i]!;
    if (quote !== null) {
      if (c === '\\') {
        out += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === quote) quote = null;
      out += c;
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      line++;
      while (i < src.length && src[i] !== '\n') i++;
      continue; // drop the comment, the newline survives for folding
    }
    if (c === '/' && src[i + 1] === '*') {
      block++;
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return { out, line, block };
}

function foldWs(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Sequence of string-literal contents (escapes preserved) — the safety gate. */
function extractLiterals(src: string): string[] {
  const lits: string[] = [];
  let i = 0;
  let quote: string | null = null;
  let cur = '';
  while (i < src.length) {
    const c = src[i]!;
    if (quote !== null) {
      if (c === '\\') {
        cur += src.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (c === quote) {
        lits.push(cur);
        cur = '';
        quote = null;
      } else {
        cur += c;
      }
    } else if (c === '"' || c === "'" || c === '`') {
      quote = c;
    }
    i++;
  }
  if (cur) lits.push(cur);
  return lits;
}

function semanticForm(s: string): string {
  return foldWs(stripComments(s).out);
}

const m: Module = {
  id: 'diff-semantic-comments',
  name: 'Semantic Comments',
  category: 'diff',
  description: 'Treats code-shaped strings as equal after stripping comments and folding whitespace, gated by conservative code-shape and literal-safety checks.',
  keywords: ['comments', 'whitespace', 'source', 'code-shape', 'normalize'],
  features: [
    { id: 'diff-semantic-comments:comment-strip', name: 'Comment stripping', description: 'Removes /* … */ and // … comments with a string-literal-aware scanner so literals containing comment markers survive.', kind: 'detector' },
    { id: 'diff-semantic-comments:whitespace-fold', name: 'Whitespace folding', description: 'Collapses whitespace runs to single spaces and trims, so indentation and break-count differences vanish — token spacing like `x = 1` vs `x=1` is deliberately NOT folded.', kind: 'detector' },
    { id: 'diff-semantic-comments:code-shape-guard', name: 'Code-shape guard', description: 'Only strings that look like code (keywords or structural punctuation density) are ever stripped — prose and URLs never qualify.', kind: 'policy' },
    { id: 'diff-semantic-comments:conservative-gate', name: 'Conservative gate', description: 'A comment marker must be present AND the string-literal sequence must be identical on both sides; otherwise the pair is left to the core string comparison.', kind: 'policy' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-semantic-comments',
      name: 'Semantic comment/whitespace equality',
      description: 'Code-shaped strings equal after comment stripping and whitespace folding.',
      applies(a, b) {
        if (typeof a !== 'string' || typeof b !== 'string') return false;
        if (a === b) return false;
        if (!looksLikeCode(a) || !looksLikeCode(b)) return false; // code-shape-guard
        if (!hasCommentMarker(a) && !hasCommentMarker(b)) return false; // conservative-gate
        const la = extractLiterals(stripComments(a).out);
        const lb = extractLiterals(stripComments(b).out);
        if (la.join('\u0000') !== lb.join('\u0000')) return false; // literal safety
        return semanticForm(a) === semanticForm(b);
      },
      compare(a, b, path) {
        const x = a as string;
        const y = b as string;
        const sa = stripComments(x);
        const sb = stripComments(y);
        log.debug(
          `[diff-semantic-comments] ${path}: equal after stripping ${sa.line + sa.block}/${sb.line + sb.block} comment(s) ` +
            `(a: ${sa.line} line, ${sa.block} block; b: ${sb.line} line, ${sb.block} block) and folding whitespace`,
        );
        return semanticForm(x) === semanticForm(y);
      },
    };
    ctx.registerDiffRule(rule);

    ctx.registerCorpus({
      id: 'diff-semantic-comments:code-strings',
      name: 'Code-shaped strings',
      category: 'diff',
      description: 'Source-code-ish strings with deterministically injected comments and whitespace variants.',
      generate(rng: Rng): unknown {
        const base = rng.pick([
          'function f(x) { return x + 1; }',
          'const add = (a, b) => a + b;',
          'class P { run() { return this.step(); } }',
          'if (x > 0) { y = x * 2; } else { y = 0; }',
          'import fs from "fs"; export const read = (p) => fs.readFileSync(p);',
          'try { parse(s); } catch (e) { log(e); }',
        ]);
        const variant = rng.pick(['line', 'block', 'ws', 'plain'] as const);
        if (variant === 'line') return base.replace('{', `{\n  // note ${rng.int(0, 99)}\n`);
        if (variant === 'block') return base.replace('{', `{\n  /* header ${rng.int(0, 99)} */\n`);
        if (variant === 'ws') return base.replaceAll(' ', '  ');
        return base;
      },
    });
  },
};

export default m;
