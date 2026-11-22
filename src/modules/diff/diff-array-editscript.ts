import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, Module } from '../../types.js';

/**
 * `ta edit-script` — minimal LCS-based edit script between two JSON files.
 *
 * Both files are read as JSON (whole-file parse; a JSONL fallback reads one
 * value per line). The element sequences are diffed with a classic
 * dynamic-programming LCS over stable canonical forms (sorted object keys),
 * producing keep/insert/delete ops written to .ta/edit-script.json.
 *
 * Cost guard: the DP table is capped at 40,000 cells (~200×200); larger inputs
 * fall back to a full delete+insert script with `lcsSkipped: true` — an honest
 * degradation instead of an O(n·m) blow-up on huge files.
 */

const LCS_CELL_CAP = 40_000;
const MAX_ELEMENTS = 5000;

type EditOp = {
  op: 'keep' | 'insert' | 'delete';
  aIndex?: number;
  bIndex?: number;
  value?: unknown;
};

/** Stable JSON form: object keys sorted, arrays positional (JSON-safe values only). */
function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? String(v);
  if (Array.isArray(v)) return `[${v.map((e) => stableStringify(e)).join(',')}]`;
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

async function readSequence(file: string): Promise<{ values: unknown[]; mode: string } | null> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const whole = JSON.parse(trimmed) as unknown;
      if (Array.isArray(whole)) return { values: whole, mode: 'json-array' };
      return { values: [whole], mode: 'json-scalar' };
    } catch {
      // fall through to JSONL
    }
  }
  const values: unknown[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      values.push(JSON.parse(t));
    } catch {
      return null;
    }
  }
  return { values, mode: 'jsonl' };
}

function lcsOps(a: unknown[], b: unknown[]): { ops: EditOp[]; lcsSkipped: boolean } {
  if (a.length * b.length > LCS_CELL_CAP) {
    const ops: EditOp[] = a.map((v, i) => ({ op: 'delete', aIndex: i, value: v }) as EditOp);
    for (let j = 0; j < b.length; j++) ops.push({ op: 'insert', bIndex: j, value: b[j] });
    return { ops, lcsSkipped: true };
  }
  const ka = a.map((v) => stableStringify(v));
  const kb = b.map((v) => stableStringify(v));
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = ka[i] === kb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops: EditOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ka[i] === kb[j]) {
      ops.push({ op: 'keep', aIndex: i, bIndex: j, value: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'delete', aIndex: i, value: a[i] });
      i++;
    } else {
      ops.push({ op: 'insert', bIndex: j, value: b[j] });
      j++;
    }
  }
  while (i < n) {
    ops.push({ op: 'delete', aIndex: i, value: a[i] });
    i++;
  }
  while (j < m) {
    ops.push({ op: 'insert', bIndex: j, value: b[j] });
    j++;
  }
  return { ops, lcsSkipped: false };
}

const m: Module = {
  id: 'diff-array-editscript',
  name: 'Edit Script (LCS)',
  category: 'diff',
  description: 'ta edit-script: minimal LCS-based insert/delete/keep script between two JSON or JSONL files, written to .ta/edit-script.json.',
  keywords: ['edit-script', 'lcs', 'diff', 'json', 'command'],
  features: [
    { id: 'diff-array-editscript:lcs-ops', name: 'LCS operations', description: 'Classic dynamic-programming longest-common-subsequence over stable canonical element forms.', kind: 'command' },
    { id: 'diff-array-editscript:insert-delete-ops', name: 'Insert/delete ops', description: 'Emits keep, insert (with bIndex), and delete (with aIndex) operations with the original values attached.', kind: 'command' },
    { id: 'diff-array-editscript:json-file-input', name: 'JSON/JSONL file input', description: 'Reads --a and --b as whole-file JSON, falling back to line-wise JSONL; JSON scalars become single-element sequences.', kind: 'command' },
    { id: 'diff-array-editscript:minimal-report', name: 'Minimal report', description: 'Writes .ta/edit-script.json with per-op counts and editDistance = inserts + deletes, the minimal script size.', kind: 'command' },
  ],
  register(ctx) {
    const cmd: CommandSpec = {
      name: 'edit-script',
      summary: 'Minimal LCS edit script (keep/insert/delete) between two JSON files.',
      usage: 'ta edit-script --a <file.json> --b <file.json>',
      run: async (args, ctx2) => {
        const fa = typeof args.flags.a === 'string' ? String(args.flags.a) : null;
        const fb = typeof args.flags.b === 'string' ? String(args.flags.b) : null;
        if (!fa || !fb) {
          ctx2.log.error('edit-script requires --a <file> and --b <file>');
          return 2;
        }
        const seqA = await readSequence(path.resolve(ctx2.config.root, fa));
        const seqB = await readSequence(path.resolve(ctx2.config.root, fb));
        if (!seqA || !seqB) {
          ctx2.log.error(`cannot parse ${fa} / ${fb} as JSON or JSONL`);
          return 1;
        }
        if (seqA.values.length > MAX_ELEMENTS || seqB.values.length > MAX_ELEMENTS) {
          ctx2.log.error(`input too large (cap ${MAX_ELEMENTS} elements per side)`);
          return 1;
        }
        const { ops, lcsSkipped } = lcsOps(seqA.values, seqB.values);
        const counts = { keep: 0, insert: 0, delete: 0 };
        for (const op of ops) counts[op.op]++;
        const editDistance = counts.insert + counts.delete;
        const out = path.join(ctx2.config.artifactsDir, 'edit-script.json');
        await fsp.mkdir(path.dirname(out), { recursive: true });
        await fsp.writeFile(
          out,
          JSON.stringify(
            {
              generatedAt: new Date().toISOString(),
              a: fa,
              b: fb,
              modeA: seqA.mode,
              modeB: seqB.mode,
              counts,
              editDistance,
              lcsSkipped,
              ops,
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
        ctx2.log.table([
          { metric: 'a elements', value: String(seqA.values.length) },
          { metric: 'b elements', value: String(seqB.values.length) },
          { metric: 'keep', value: String(counts.keep) },
          { metric: 'insert', value: String(counts.insert) },
          { metric: 'delete', value: String(counts.delete) },
          { metric: 'edit distance', value: String(editDistance) },
        ]);
        ctx2.log.info(`edit script written to ${out}${lcsSkipped ? ' (LCS skipped: input exceeded the cell cap)' : ''}`);
        return 0;
      },
    };
    ctx.registerCommand(cmd);
  },
};

export default m;
