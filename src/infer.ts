import type { TypeSketch } from './types.js';

/**
 * Runtime-evidence type inference: turn observed values into a TypeScript
 * type expression. Powers `ta port`, module port transforms, and the
 * `PortContext.inferType` extension point.
 */

interface InferOpts {
  maxUnionWidth?: number;   // default 6
  maxKeys?: number;         // default 24
  maxDepth?: number;        // default 8 — guards exponential blowup on deep nesting
}

export function inferType(values: unknown[], opts: InferOpts = {}, depth = 0): TypeSketch {
  const maxUnion = opts.maxUnionWidth ?? 6;
  const maxDepth = opts.maxDepth ?? 8;
  const samples = values.slice(0, 3);
  if (depth >= maxDepth) {
    return { kind: 'opaque', tsType: 'unknown /* nesting deeper than inference cap */', samples };
  }
  const nonNull = values.filter((v) => v !== null && v !== undefined);
  const hasNull = values.some((v) => v === null);
  const hasUndefined = values.some((v) => v === undefined);

  const parts = new Set<string>();
  for (const v of nonNull) parts.add(baseType(v, maxUnion, opts, depth));
  let union = [...parts];
  if (hasNull) union.push('null');
  if (hasUndefined) union.push('undefined');
  if (union.length === 0) union = ['undefined'];

  let tsType: string;
  if (union.length === 1) tsType = union[0]!;
  else if (union.length > maxUnion) {
    // widen: numeric-ish → number, string-ish → string, else collapse to unknown
    const widened = new Set<string>();
    for (const u of union) {
      if (u === 'null' || u === 'undefined') { widened.add(u); continue; }
      if (/^(string|number|bigint|boolean|symbol)$/.test(u)) widened.add(u);
      else if (u.endsWith('[]')) widened.add(`${u.slice(0, -2) ?? 'unknown'}[]`);
      else widened.add(u);
    }
    const w = [...widened];
    tsType = w.length <= maxUnion ? w.join(' | ') : `unknown /* ${union.length} observed kinds */`;
  } else {
    tsType = union.join(' | ');
  }

  return {
    kind: union.length === 1 ? kindOf(nonNull[0]) : 'union',
    tsType,
    samples,
  };
}

function kindOf(v: unknown): TypeSketch['kind'] {
  if (v === null || v === undefined) return 'primitive';
  switch (typeof v) {
    case 'number': case 'string': case 'boolean': case 'bigint': case 'symbol': return 'primitive';
    case 'function': return 'function';
  }
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'map';
  if (v instanceof Set) return 'set';
  if (typeof v === 'object') return 'object';
  return 'opaque';
}

function baseType(v: unknown, maxUnion: number, opts: InferOpts, depth: number): string {
  switch (typeof v) {
    case 'boolean': return 'boolean';
    case 'number': {
      if (Number.isNaN(v)) return 'number';
      if (Number.isInteger(v)) return 'number';
      return 'number';
    }
    case 'string': return 'string';
    case 'bigint': return 'bigint';
    case 'symbol': return 'symbol';
    case 'function': {
      const fn = v as { prototype?: unknown };
      return fn.prototype && (fn.prototype as { constructor?: unknown }).constructor === fn
        ? 'new (...args: unknown[]) => unknown'
        : '(...args: unknown[]) => unknown';
    }
    case 'undefined': return 'undefined';
  }
  if (v === null) return 'null';
  if (Array.isArray(v)) {
    // tuple detection only for primitive arrays: re-inferring object subtrees
    // here would make inference exponential on deep structures
    const allPrimitive = v.every((e) => e === null || (typeof e !== 'object' && typeof e !== 'function'));
    if (allPrimitive && v.length > 0 && v.length <= 5 && depth < 4 && isTupleLike(v)) {
      const elems = v.map((e) => inferType([e], { maxUnionWidth: maxUnion }, depth + 1).tsType);
      return `[${elems.join(', ')}]`;
    }
    const elem = inferType(v.length ? v : [null], { maxUnionWidth: maxUnion }, depth + 1);
    return `${elem.tsType.includes(' ') ? `(${elem.tsType})` : elem.tsType}[]`;
  }
  if (v instanceof Map) {
    const keys = [...v.keys()];
    const vals = [...v.values()];
    return `Map<${inferType(keys.length ? keys : [null], { maxUnionWidth: maxUnion }, depth + 1).tsType}, ${inferType(vals.length ? vals : [null], { maxUnionWidth: maxUnion }, depth + 1).tsType}>`;
  }
  if (v instanceof Set) {
    const items = [...v.values()];
    return `Set<${inferType(items.length ? items : [null], { maxUnionWidth: maxUnion }, depth + 1).tsType}>`;
  }
  if (v instanceof Date) return 'Date';
  if (v instanceof RegExp) return 'RegExp';
  if (v instanceof Error) return 'Error';
  if (ArrayBuffer.isView(v)) return v.constructor.name;
  if (typeof v === 'object') {
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).slice(0, opts.maxKeys ?? 24);
    const body: string[] = [];
    const keySet = new Set(keys);
    for (const k of keys) {
      const val = obj[k];
      const suffix = val === undefined && keys.length < Object.keys(obj).length ? '?' : '';
      const t = inferType([val], { maxUnionWidth: maxUnion, maxKeys: opts.maxKeys }, depth + 1).tsType;
      const kn = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k);
      body.push(`${kn}${suffix}: ${t};`);
    }
    if (Object.keys(obj).length > (opts.maxKeys ?? 24)) body.push(`/* +${Object.keys(obj).length - (opts.maxKeys ?? 24)} more */`);
    // optional marker: keys present in some objects and absent in others
    return keySet.size ? `{\n  ${body.join('\n  ')}\n}` : 'Record<string, never>';
  }
  return 'unknown';
}

function isTupleLike(arr: unknown[]): boolean {
  // arrays of the same length with per-index-stable types across samples
  const first = inferType([arr[0] ?? null], { maxUnionWidth: 2, maxDepth: 4 });
  return arr.length > 1 && arr.slice(1).some((e) => inferType([e ?? null], { maxUnionWidth: 2, maxDepth: 4 }).tsType !== first.tsType);
}
