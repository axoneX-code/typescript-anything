import type { DiffRule, Module, Rng } from '../../types.js';

/**
 * JSON-pointer utilities for `ta diff`.
 *
 * parse/escape implement RFC-6902 pointer syntax end to end: '~' → '~0',
 * '/' → '~1' escaping on the way out, the reverse on the way in, '#' as the
 * URI-fragment prefix, '' as the root pointer, and strictly-numeric array
 * indices (the '-' append token is unresolvable for reads). They are exposed
 * through two real surfaces:
 *
 * - a corpus of {a:{b:[…]}}-shaped torture inputs whose keys need escaping
 *   ('a~b', 'c/d', '#frag'), so record/replay/fuzz exercise pointer escaping;
 * - a DiffRule that drills down each side's own `target` at its own `ptr`
 *   and compares the resolved values through the full rule chain (recurse).
 *   Unresolvable or malformed pointers are flagged, not silently equal.
 */

function isPlainish(v: unknown): boolean {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function escapeToken(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Parse a JSON pointer ('', '#', '/a/b', '/a/0', '/a~1b') into tokens, or null if malformed. */
function parsePointer(ptr: string): string[] | null {
  let p = ptr;
  if (p.startsWith('#')) p = p.slice(1); // URI-fragment form '#/a/b'
  if (p === '') return []; // root pointer
  if (!p.startsWith('/')) return null;
  return p
    .slice(1)
    .split('/')
    .map((tok) => tok.replaceAll('~1', '/').replaceAll('~0', '~'));
}

interface Resolved {
  ok: boolean;
  value?: unknown;
}

/** Drill a pointer through arrays (strict indices) and plain objects. */
function resolvePointer(root: unknown, tokens: readonly string[]): Resolved {
  let cur: unknown = root;
  for (const t of tokens) {
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9][0-9]*)$/.test(t)) return { ok: false }; // '-'/non-index unresolvable for reads
      const idx = Number(t);
      if (idx >= cur.length) return { ok: false };
      cur = cur[idx];
    } else if (isPlainish(cur)) {
      const rec = cur as Record<string, unknown>;
      if (!Object.prototype.hasOwnProperty.call(rec, t)) return { ok: false };
      cur = rec[t];
    } else {
      return { ok: false };
    }
  }
  return { ok: true, value: cur };
}

const m: Module = {
  id: 'diff-json-pointer',
  name: 'JSON Pointer Utilities',
  category: 'diff',
  description: 'RFC-6902 pointer parse/escape utilities with a pointer-escape torture corpus and a drill-down diff rule.',
  keywords: ['json-pointer', 'rfc6902', 'escape', 'drill-down', 'corpus'],
  features: [
    { id: 'diff-json-pointer:pointer-escape', name: 'Pointer escaping', description: 'Escapes and unescapes ~0/~1 tokens exactly per RFC-6902; keys like "a~b" and "c/d" round-trip through pointers.', kind: 'utility' },
    { id: 'diff-json-pointer:drill-down', name: 'Drill-down rule', description: 'A DiffRule resolving each side\'s ptr into its own target and comparing the pointed values through the full rule chain.', kind: 'detector' },
    { id: 'diff-json-pointer:array-index-pointer', name: 'Array-index pointers', description: 'Strictly-numeric array indices resolve element-wise; the RFC "-" append token and out-of-range indices are flagged as unresolvable.', kind: 'utility' },
    { id: 'diff-json-pointer:root-pointer', name: 'Root pointer', description: "'' and '#' resolve to the entire target document, so a root-level comparison still flows through the rule chain.", kind: 'utility' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-json-pointer',
      name: 'Pointer drill-down comparison',
      description: 'Compares values resolved at each side\'s own JSON pointer.',
      applies(a, b) {
        if (!isPlainish(a) || !isPlainish(b)) return false;
        const A = a as Record<string, unknown>;
        const B = b as Record<string, unknown>;
        return (
          typeof A.ptr === 'string' &&
          typeof B.ptr === 'string' &&
          Object.prototype.hasOwnProperty.call(A, 'target') &&
          Object.prototype.hasOwnProperty.call(B, 'target')
        );
      },
      compare(a, b, path, recurse) {
        const A = a as Record<string, unknown>;
        const B = b as Record<string, unknown>;
        const ta = parsePointer(String(A.ptr));
        const tb = parsePointer(String(B.ptr));
        if (ta === null || tb === null) {
          log.warn(`[diff-json-pointer] ${path}: malformed pointer (${String(A.ptr)} / ${String(B.ptr)}) — flagged`);
          return false;
        }
        if (ta.join('\u0000') !== tb.join('\u0000')) {
          log.debug(`[diff-json-pointer] ${path}: pointers differ (${String(A.ptr)} vs ${String(B.ptr)}); comparing each side at its own pointer`);
        }
        const ra = resolvePointer(A.target, ta);
        const rb = resolvePointer(B.target, tb);
        if (!ra.ok || !rb.ok) {
          log.warn(
            `[diff-json-pointer] ${path}: pointer ${String(A.ptr)} / ${String(B.ptr)} does not resolve ` +
              '(root, array index, or key miss) — flagged',
          );
          return false;
        }
        return recurse(ra.value, rb.value, `${path}${String(A.ptr)}`);
      },
    };
    ctx.registerDiffRule(rule);

    ctx.registerCorpus({
      id: 'diff-json-pointer:escape-torture',
      name: 'Pointer-escape torture inputs',
      category: 'diff',
      description: '{a:{b:[1]}}-shaped nested inputs with keys that require ~0/~1 pointer escaping.',
      generate(rng: Rng): unknown {
        const escKey = rng.pick(['a~b', 'c/d', '#frag', 'e~0f', 'g~1h']);
        const leaf = rng.int(0, 999);
        const ptr = rng.pick([
          '/a/b/0',
          '/a/b/1',
          `/${escapeToken(escKey)}`,
          '',
          '#',
          '/a',
          '/missing',
        ]);
        const target: Record<string, unknown> = { a: { b: [leaf, rng.string(rng.int(1, 8))] } };
        target[escKey] = leaf;
        if (rng.bool()) {
          return { ptr, target };
        }
        return target; // bare nested shape for plain drill-down tests
      },
    });
  },
};

export default m;
