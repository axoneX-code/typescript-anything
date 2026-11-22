import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-query — `ta query` runs jq-lite expressions over .ta/state.json (or
 * any JSON file via --file): dotted paths with [index] segments resolve
 * values, --paths lists leaf paths, --filter key=value keeps matching array
 * elements, and --format switches between pretty JSON and raw output.
 */

interface Seg { key?: string; index?: number }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Parse "a.b[0].c" into {key}/{index} segments. */
function parsePath(expr: string): Seg[] {
  const segs: Seg[] = [];
  const re = /([^[.\]]+)|\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(expr)) !== null) {
    if (m[1] !== undefined) segs.push({ key: m[1] });
    else if (m[2] !== undefined) segs.push({ index: Number(m[2]) });
  }
  return segs;
}

/** Resolve segments against the root; a type mismatch yields undefined. */
function resolve(root: unknown, segs: Seg[]): unknown {
  let cur: unknown = root;
  for (const s of segs) {
    if (s.key !== undefined) {
      if (!isRecord(cur)) return undefined;
      cur = cur[s.key];
    } else if (s.index !== undefined) {
      if (!Array.isArray(cur)) return undefined;
      cur = cur[s.index];
    }
  }
  return cur;
}

/** Leaf paths under a value, dotted for records and [i] for arrays. */
function leafPaths(v: unknown, prefix: string, out: string[], limit: number): void {
  if (out.length >= limit) return;
  if (isRecord(v)) {
    for (const k of Object.keys(v)) leafPaths(v[k], prefix ? `${prefix}.${k}` : k, out, limit);
  } else if (Array.isArray(v)) {
    for (let i = 0; i < v.length; i++) leafPaths(v[i], `${prefix}[${i}]`, out, limit);
  } else {
    out.push(prefix || '(root)');
  }
}

/** --filter k=v: JSON-parsed comparison first, string comparison as fallback. */
function matches(el: unknown, key: string, rawValue: string): boolean {
  if (!isRecord(el)) return false;
  const v = el[key];
  if (v === undefined) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue) as unknown;
  } catch {
    parsed = undefined;
  }
  if ((typeof parsed === 'number' || typeof parsed === 'boolean' || parsed === null) && v === parsed) return true;
  return String(v) === rawValue;
}

const queryCommand: CommandSpec = {
  name: 'query',
  summary: 'jq-lite queries over .ta/state.json: dotted get, --paths leaf listing, --filter key=value, and --format json|raw.',
  usage: 'ta query [path] [--file <json>] [--paths] [--filter key=value] [--format json|raw]',
  description: 'Resolves dotted paths with [index] segments against the state store, lists leaf paths, filters array elements by property equality, and prints results as pretty JSON or raw scalars.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const fileFlag = args.flags['file'];
    const file = typeof fileFlag === 'string' && fileFlag !== '' ? fileFlag : path.join(ctx.config.artifactsDir, 'state.json');
    let root: unknown;
    try {
      root = JSON.parse(await fsp.readFile(file, 'utf8')) as unknown;
    } catch {
      ctx.log.error(`query: cannot read JSON from ${file} — run: ta state set <key> <json> (or pass --file)`);
      return 2;
    }

    const expr = args.positionals[0] ?? '';
    const value = resolve(root, parsePath(expr));
    if (expr !== '' && value === undefined) {
      ctx.log.error(`query: path "${expr}" not found in ${path.relative(ctx.config.root, file)}`);
      return 1;
    }

    if (args.flags['paths'] === true) {
      const out: string[] = [];
      leafPaths(value, '', out, 200);
      for (const p of out) ctx.log.info(p);
      if (out.length === 0) ctx.log.warn('query: no leaf paths under this value');
      return 0;
    }

    const filter = args.flags['filter'];
    let result: unknown = value;
    if (typeof filter === 'string' && filter.includes('=')) {
      if (!Array.isArray(value)) {
        ctx.log.error('query: --filter applies to arrays — this path resolved to a non-array');
        return 2;
      }
      const eq = filter.indexOf('=');
      const key = filter.slice(0, eq);
      const rawValue = filter.slice(eq + 1);
      result = value.filter((el) => matches(el, key, rawValue));
    }

    if (args.flags['format'] === 'raw') {
      if (typeof result === 'string') ctx.log.info(result);
      else ctx.log.info(JSON.stringify(result ?? null));
      return 0;
    }
    ctx.log.info(JSON.stringify(result, null, 2));
    return 0;
  },
};

const m: Module = {
  id: 'state-query',
  name: 'State Query',
  category: 'state',
  description: '`ta query` answers jq-lite questions against .ta/state.json (or any JSON file): dotted path get with array indices, leaf path listing, array filtering by property, and json/raw output formatting.',
  keywords: ['query', 'jq', 'json', 'path', 'filter'],
  features: [
    { id: 'state-query:get', name: 'Path get', description: 'Dotted expressions like data.stats.sets or cases[0].unit resolve through records and arrays; a missing or type-mismatched path exits 1 with the offending expression.', kind: 'command' },
    { id: 'state-query:filter', name: 'Array filter', description: '--filter key=value keeps array elements whose property matches — JSON-parsed equality for numbers/booleans/null, string equality otherwise.', kind: 'command' },
    { id: 'state-query:paths', name: 'Path list', description: '--paths enumerates up to 200 leaf paths under the resolved value, using dotted keys for records and [i] for array elements.', kind: 'utility' },
    { id: 'state-query:format', name: 'Output format', description: '--format json (default) pretty-prints the result; --format raw prints strings bare and other values as compact JSON for shell consumption.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(queryCommand);
  },
};

export default m;
