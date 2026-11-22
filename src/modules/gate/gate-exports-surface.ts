import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface ManifestEntry {
  src: string;
  out: string;
}

function manifestEntries(ctx: GateContext): ManifestEntry[] | null {
  const man = ctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const out: ManifestEntry[] = [];
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.src === 'string' && typeof r.out === 'string') out.push({ src: r.src, out: r.out });
  }
  return out;
}

/** Named export declarations (function/class/const/let/var, optional async/default). */
const EXPORT_RE = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;

function namedExports(text: string): string[] {
  const found = new Set<string>();
  EXPORT_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = EXPORT_RE.exec(text)) !== null) {
    found.add(m[1] ?? '');
  }
  return [...found].sort();
}

const EXPORT_FN = /(?:^|\n)\s*export\s+(?:async\s+)?function\*?\s+/g;
const EXPORT_CONST = /(?:^|\n)\s*export\s+(?:async\s+)?const\s+/g;
const EXPORT_CLASS = /(?:^|\n)\s*export\s+(?:async\s+)?class\s+/g;
const EXPORT_ASYNC_FN = /(?:^|\n)\s*export\s+async\s+function\s/g;

function countMatches(text: string, re: RegExp): number {
  re.lastIndex = 0;
  let n = 0;
  while (re.exec(text) !== null) n++;
  return n;
}

const m: Module = {
  id: 'gate-exports-surface',
  name: 'Exports Surface Gate',
  category: 'gate',
  description: 'Compares named exports between each source file and its ported counterpart: removals fail, additions warn as an API surface change.',
  keywords: ['exports', 'api-surface', 'parity', 'breaking-change'],
  features: [
    { id: 'gate-exports-surface:named-export-diff', name: 'Named export diff', description: 'Diffs the named export sets of every src/out pair in the port manifest.', kind: 'check' },
    { id: 'gate-exports-surface:added-warn', name: 'Added warns', description: 'Exports that only exist in the port are a deliberate surface change — reported as a warning with a minor-bump note.', kind: 'check' },
    { id: 'gate-exports-surface:removed-fail', name: 'Removed fails', description: 'Exports present in the source but missing from the port fail the gate — consumers would break.', kind: 'check' },
    { id: 'gate-exports-surface:surface-baseline', name: 'Surface baseline', description: 'Every run records a machine-comparable inventory of exported functions, consts, and classes as the baseline record.', kind: 'check' },
  ],
  register(ctx) {
    const diffCheck: GateCheck = {
      id: 'gate-exports-surface:diff',
      name: 'Named export diff',
      severity: 'error',
      description: 'Per-file comparison of named exports; removals fail, additions warn.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-exports-surface:diff';
        try {
          const entries = manifestEntries(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'error', 'no port manifest — export diff skipped', []);
          }
          const details: string[] = [];
          let removedTotal = 0;
          let addedTotal = 0;
          let skipped = 0;
          for (const e of entries) {
            const srcText = gctx.readFileText(e.src);
            const outText = gctx.readFileText(e.out);
            if (srcText === null || outText === null) {
              skipped++;
              continue;
            }
            const a = namedExports(srcText);
            const b = namedExports(outText);
            const removed = a.filter((n) => !b.includes(n));
            const added = b.filter((n) => !a.includes(n));
            removedTotal += removed.length;
            addedTotal += added.length;
            if (removed.length > 0 || added.length > 0) {
              details.push(`${e.src}: removed [${removed.join(', ')}] added [${added.join(', ')}]`);
            }
          }
          if (removedTotal > 0) {
            return res(id, 'fail', 'error', `API surface shrank: ${removedTotal} exports removed across ${entries.length - skipped} pairs (removed-fail)`, details.slice(0, 12));
          }
          if (addedTotal > 0) {
            return res(id, 'warn', 'error', `${addedTotal} exports added (surface change — added-warn, bump the minor version)`, details.slice(0, 12));
          }
          return res(id, 'pass', 'error', `named export surface preserved across ${entries.length - skipped} pairs (named-export-diff)`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const baselineCheck: GateCheck = {
      id: 'gate-exports-surface:baseline',
      name: 'Surface baseline inventory',
      severity: 'warn',
      description: 'Records the export-kind inventory of the ported output as the surface baseline.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-exports-surface:baseline';
        try {
          const entries = manifestEntries(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'warn', 'no port manifest — baseline inventory skipped', []);
          }
          let fns = 0;
          let consts = 0;
          let classes = 0;
          let asyncFns = 0;
          const perFile: Array<{ file: string; count: number }> = [];
          for (const e of entries) {
            const text = gctx.readFileText(e.out);
            if (text === null) continue;
            const f = countMatches(text, EXPORT_FN);
            const c = countMatches(text, EXPORT_CONST);
            const k = countMatches(text, EXPORT_CLASS);
            fns += f;
            consts += c;
            classes += k;
            asyncFns += countMatches(text, EXPORT_ASYNC_FN);
            perFile.push({ file: e.out, count: f + c + k });
          }
          if (perFile.length === 0) {
            return res(id, 'skip', 'warn', 'ported files unreadable — baseline inventory skipped', []);
          }
          perFile.sort((a, b) => b.count - a.count);
          const details = [
            `functions ${fns} (async ${asyncFns}), consts ${consts}, classes ${classes}`,
            ...perFile.slice(0, 8).map((p) => `top: ${p.file} with ${p.count} exports`),
          ];
          return res(id, 'pass', 'warn', `surface baseline: ${fns + consts + classes} exports across ${perFile.length} ported files`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(diffCheck);
    ctx.registerCheck(baselineCheck);
  },
};

export default m;
