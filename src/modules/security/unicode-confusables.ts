import type { CheckResult, Corpus, GateContext, GateCheck, Module, Rng } from '../../types.js';

/**
 * unicode-confusables — homoglyph twin identifiers. A confusable table
 * maps visual twins (rn/m, l/I/1, O/0, Cyrillic е/a lookalikes) to one
 * skeleton per character sequence; the gate check flags two distinct
 * declared identifiers in the same file that share a skeleton, and the
 * corpus generates labeled confusable payload pairs for fuzz/record.
 * All non-ASCII twins are written as escapes so this module never flags
 * its own declarations.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function lineOf(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** confusable-table: every group renders identically across its members. */
const CHAR_MAP = new Map<string, string>([
  ['\u0435', 'e'], // cyrillic ie — twin of latin e
  ['\u0430', 'a'], // cyrillic a — twin of latin a
  ['O', '0'],
  ['0', '0'],
  ['l', '1'],
  ['I', '1'],
  ['1', '1'],
]);

/** Skeleton of an identifier: rn collapses to m, every twin maps to its group key. */
function skeleton(name: string): string {
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === 'r' && name[i + 1] === 'n') {
      out += 'm';
      i++;
      continue;
    }
    out += CHAR_MAP.get(ch) ?? ch;
  }
  return out;
}

/** First-party sources; fixture trees with intentional lookalikes are out of scope. */
function prodSources(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) => {
      if (!/\.(?:ts|js|mjs|cjs)$/.test(rel)) return false;
      if (rel.endsWith('.d.ts') || rel.startsWith('dist/')) return false;
      if (rel.startsWith('src/modules/fuzz/')) return false;
      if (rel.startsWith('test/') || rel.startsWith('tests/')) return false;
      if (rel.startsWith('examples/') || rel.includes('/fixtures/')) return false;
      return true;
    });
  } catch {
    return [];
  }
}

const DECL_RE = /(?:^|\n)[ \t]*(?:export\s+)?(?:abstract\s+)?(?:const|let|var|function\*?|class|type|interface|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;

interface Decl {
  name: string;
  line: number;
}

function declarations(text: string): Decl[] {
  const out: Decl[] = [];
  DECL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = DECL_RE.exec(text)) !== null) {
    out.push({ name: m[1] as string, line: lineOf(text, m.index) });
  }
  return out;
}

/** Corpus material: base words that survive each substitution with a true twin. */
const CASES: ReadonlyArray<{ group: string; words: readonly string[]; find: RegExp; replace: string }> = [
  { group: 'rn/m', words: ['admin', 'clam', 'sum', 'terminal'], find: /m/g, replace: 'rn' },
  { group: 'l/I/1', words: ['clerk', 'public', 'file', 'plus'], find: /l/g, replace: 'I' },
  { group: 'O/0', words: ['myOrder', 'objOwner'], find: /O/g, replace: '0' },
  { group: '\u0435/e', words: ['true', 'scope', 'value'], find: /e/g, replace: '\u0435' },
  { group: '\u0430/a', words: ['cat', 'admin', 'batch'], find: /a/g, replace: '\u0430' },
];

const pairsCorpus: Corpus = {
  id: 'unicode-confusables:pairs',
  name: 'Confusable identifier pairs',
  category: 'unicode',
  description: 'Labeled confusable payload pairs: a base word and its homoglyph twin, with the substitution group and live skeleton equality evidence.',
  generate(rng: Rng): unknown {
    const c = rng.pick(CASES);
    const base = rng.pick(c.words);
    const twin = base.replace(c.find, c.replace);
    return {
      kind: 'confusable-pair',
      group: c.group,
      base,
      twin,
      sameSkeleton: skeleton(base) === skeleton(twin), // corpus-payloads carry the equality verdict
      renderHint: 'twin renders like the base but compares unequal',
    };
  },
};

const m: Module = {
  id: 'unicode-confusables',
  name: 'Unicode Confusables',
  category: 'security',
  description: 'Flags identifier declarations that are confusable twins within one file (rn/m, l/I/1, O/0, Cyrillic lookalikes) and generates labeled confusable payloads for fuzzing.',
  keywords: ['confusables', 'homoglyph', 'unicode', 'security', 'identifier'],
  features: [
    { id: 'unicode-confusables:confusable-table', name: 'Confusable table', description: 'Character-level twin table (rn/m, l/I/1, O/0, cyrillic е/e and а/a) driving the skeleton function.', kind: 'detector' },
    { id: 'unicode-confusables:twin-identifiers', name: 'Twin identifiers', description: 'Flags two distinct declared identifiers in the same file that share a confusable skeleton.', kind: 'detector' },
    { id: 'unicode-confusables:corpus-payloads', name: 'Corpus payloads', description: 'Generates base/twin payload pairs labeled by substitution group with live skeleton-equality evidence.', kind: 'corpus' },
    { id: 'unicode-confusables:fileline-report', name: 'File:line report', description: 'Every twin finding carries the file and the declaration line of the second twin.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'unicode-confusables:twins',
      name: 'Confusable twin identifiers',
      severity: 'warn',
      description: 'Detects identifiers declared in the same file that render identically but compare unequal.',
      run(gctx: GateContext): CheckResult {
        const id = 'unicode-confusables:twins';
        try {
          const files = prodSources(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no first-party sources to scan', []);
          const findings: string[] = [];
          let declarationsSeen = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            const decls = declarations(text);
            declarationsSeen += decls.length;
            const bySkeleton = new Map<string, Decl[]>();
            for (const d of decls) {
              const sk = skeleton(d.name);
              const bucket = bySkeleton.get(sk) ?? [];
              bucket.push(d);
              bySkeleton.set(sk, bucket);
            }
            for (const bucket of bySkeleton.values()) {
              const distinct = new Set(bucket.map((d) => d.name));
              if (distinct.size < 2) continue;
              const names = [...distinct];
              const b = bucket.find((d) => d.name === names[1]) as Decl;
              findings.push(`${f}:${b.line} twin identifiers: '${names[0]}' and '${names[1]}' share the confusable skeleton '${skeleton(names[0] as string)}' (confusable-table)`);
            }
          }
          if (findings.length > 0) {
            return res(id, 'warn', 'warn', `${findings.length} confusable twin pairs across ${files.length} files (${declarationsSeen} declarations scanned)`, findings.slice(0, 10));
          }
          return res(id, 'pass', 'warn', `no confusable twin identifiers across ${files.length} files (${declarationsSeen} declarations scanned)`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
    ctx.registerCorpus(pairsCorpus);
  },
};

export default m;
