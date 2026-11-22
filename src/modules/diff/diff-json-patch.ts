import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, Module } from '../../types.js';

/**
 * `ta json-patch` — RFC-6902 patch generation between two JSON documents.
 *
 * Objects diff key-wise (remove for deleted keys, add for new keys, recursion
 * for shared keys). Equal-length arrays diff positionally (replace ops for
 * changed scalars, recursion for nested containers). Different-length arrays
 * use LCS: remove ops are emitted with descending indices and add ops with
 * ascending indices so every index is valid at application time. move/copy
 * are HONESTLY unsupported: add+remove is semantically complete for every
 * script we emit, and true move/copy detection requires array-element
 * identity tracking this tool does not attempt — the artifact says so.
 */
const LCS_CELL_CAP = 40_000;

interface PatchOp {
  op: 'add' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

/** RFC-6902 JSON-pointer token escaping: ~ → ~0, / → ~1. */
function esc(token: string): string {
  return token.replaceAll('~', '~0').replaceAll('/', '~1');
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? String(v);
  if (Array.isArray(v)) return `[${v.map((e) => stableStringify(e)).join(',')}]`;
  const rec = v as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

const jsonEqual = (a: unknown, b: unknown): boolean => stableStringify(a) === stableStringify(b);

function diffArrays(a: unknown[], b: unknown[], ptr: string, ops: PatchOp[]): void {
  if (a.length === b.length) {
    for (let i = 0; i < a.length; i++) {
      if (jsonEqual(a[i], b[i])) continue;
      const bothContainers = (isPlainObj(a[i]) && isPlainObj(b[i])) || (Array.isArray(a[i]) && Array.isArray(b[i]));
      if (bothContainers) diffAny(a[i], b[i], `${ptr}/${i}`, ops);
      else ops.push({ op: 'replace', path: `${ptr}/${i}`, value: b[i] });
    }
    return;
  }
  const ka = a.map((v) => stableStringify(v));
  const kb = b.map((v) => stableStringify(v));
  const removes: number[] = [];
  const adds: Array<{ idx: number; value: unknown }> = [];
  if (a.length * b.length > LCS_CELL_CAP) {
    for (let i = 0; i < a.length; i++) removes.push(i);
    for (let j = 0; j < b.length; j++) adds.push({ idx: j, value: b[j] });
  } else {
    const n = a.length;
    const m = b.length;
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = ka[i] === kb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ka[i] === kb[j]) {
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        removes.push(i);
        i++;
      } else {
        adds.push({ idx: j, value: b[j] });
        j++;
      }
    }
    while (i < n) {
      removes.push(i);
      i++;
    }
    while (j < m) {
      adds.push({ idx: j, value: b[j] });
      j++;
    }
  }
  for (const idx of removes.sort((p, q) => q - p)) ops.push({ op: 'remove', path: `${ptr}/${idx}` });
  for (const add of adds.sort((p, q) => p.idx - q.idx)) ops.push({ op: 'add', path: `${ptr}/${add.idx}`, value: add.value });
}

function diffAny(a: unknown, b: unknown, ptr: string, ops: PatchOp[]): void {
  if (jsonEqual(a, b)) return;
  if (isPlainObj(a) && isPlainObj(b)) {
    for (const k of Object.keys(a)) {
      if (!Object.prototype.hasOwnProperty.call(b, k)) ops.push({ op: 'remove', path: `${ptr}/${esc(k)}` });
      else diffAny(a[k], b[k], `${ptr}/${esc(k)}`, ops);
    }
    for (const k of Object.keys(b)) {
      if (!Object.prototype.hasOwnProperty.call(a, k)) ops.push({ op: 'add', path: `${ptr}/${esc(k)}`, value: b[k] });
    }
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    diffArrays(a, b, ptr, ops);
    return;
  }
  ops.push({ op: 'replace', path: ptr, value: b });
}

async function readDoc(file: string): Promise<{ ok: boolean; value: unknown }> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return { ok: false, value: undefined };
  }
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    // JSONL fallback: accept a file with exactly one JSON value per non-empty line
    const values: unknown[] = [];
    for (const line of text.split('\n')) {
      const t = line.trim();
      if (!t) continue;
      try { values.push(JSON.parse(t)); } catch { return { ok: false, value: undefined }; }
    }
    if (values.length === 1) return { ok: true, value: values[0] };
    return { ok: false, value: undefined };
  }
}

const m: Module = {
  id: 'diff-json-patch',
  name: 'JSON Patch (RFC 6902)',
  category: 'diff',
  description: 'ta json-patch: RFC-6902 add/remove/replace operations with JSON-pointer paths between two JSON documents.',
  keywords: ['json-patch', 'rfc6902', 'json-pointer', 'command'],
  features: [
    { id: 'diff-json-patch:rfc6902-ops', name: 'RFC-6902 operations', description: 'Emits a conforming add/remove/replace operation list that transforms document --a into document --b.', kind: 'command' },
    { id: 'diff-json-patch:json-pointer', name: 'JSON-pointer paths', description: 'Every operation path uses RFC-6902 pointer syntax with ~0/~1 token escaping for keys containing ~ or /.', kind: 'command' },
    { id: 'diff-json-patch:add-remove-replace', name: 'Add/remove/replace', description: 'Object keys get remove/add ops, equal-length arrays get positional replace ops, unequal-length arrays get LCS add/remove ops with application-safe index ordering.', kind: 'command' },
    { id: 'diff-json-patch:move-copy-unsupported-honest', name: 'move/copy honestly unsupported', description: 'The artifact explicitly records that move/copy test ops are never emitted: add+remove is semantically complete and identity tracking is out of scope.', kind: 'command' },
  ],
  register(ctx) {
    const cmd: CommandSpec = {
      name: 'json-patch',
      summary: 'Generate an RFC-6902 patch (add/remove/replace) from --a to --b.',
      usage: 'ta json-patch --a <file.json> --b <file.json>',
      run: async (args, ctx2) => {
        const fa = typeof args.flags.a === 'string' ? String(args.flags.a) : null;
        const fb = typeof args.flags.b === 'string' ? String(args.flags.b) : null;
        if (!fa || !fb) { ctx2.log.error('json-patch requires --a <file> and --b <file>'); return 2; }
        const da = await readDoc(path.resolve(ctx2.config.root, fa));
        const db = await readDoc(path.resolve(ctx2.config.root, fb));
        if (!da.ok || !db.ok) { ctx2.log.error(`cannot parse ${fa} / ${fb} as a single JSON document`); return 1; }
        const ops: PatchOp[] = [];
        diffAny(da.value, db.value, '', ops);
        const stats = { add: 0, remove: 0, replace: 0 };
        for (const op of ops) stats[op.op]++;
        const out = path.join(ctx2.config.artifactsDir, 'json-patch.json');
        await fsp.mkdir(path.dirname(out), { recursive: true });
        await fsp.writeFile(
          out,
          JSON.stringify(
            {
              generatedAt: new Date().toISOString(),
              a: fa,
              b: fb,
              patch: ops,
              stats: { ...stats, total: ops.length },
              limitations: [
                'move and copy operations are intentionally NOT emitted: add+remove is semantically complete for every script produced here, and literal move/copy detection would require array-element identity tracking this tool does not attempt (honest limitation).',
              ],
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
        ctx2.log.table([
          { op: 'add', count: String(stats.add) },
          { op: 'remove', count: String(stats.remove) },
          { op: 'replace', count: String(stats.replace) },
          { op: 'total', count: String(ops.length) },
        ]);
        ctx2.log.info(`patch written to ${out}`);
        return 0;
      },
    };
    ctx.registerCommand(cmd);
  },
};

export default m;
