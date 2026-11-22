import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';
import { fnv1aHex } from '../../util.js';

/**
 * port-recursive-infer — detects self-referential shapes in decoded evidence
 * (an object nested inside its own array/collection reproducing the parent
 * shape) and suggests a recursive type (`type Tree = { children: Tree[] }`).
 * The scan is depth-bounded and cycle-guarded by object identity.
 */
const MARKER_ID = 'port-recursive-infer:recursion';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

const MAX_DEPTH = 6;

interface UnitAgg { unit: string; values: unknown[]; count: number }

function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, values: [], count: 0 };
    agg.count++;
    for (const encoded of [c.input, c.output]) {
      if (encoded === undefined) continue;
      try { agg.values.push(ser.decode(encoded)); } catch { /* skip undecodable evidence value */ }
    }
    map.set(c.unit, agg);
  }
  return [...map.values()];
}

function isPlainObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    && !(v instanceof Map) && !(v instanceof Set) && !(v instanceof Date)
    && !(v instanceof RegExp) && !(v instanceof Error) && !ArrayBuffer.isView(v);
}

function baseKind(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  switch (typeof v) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'bigint': return 'bigint';
    case 'symbol': return 'symbol';
    case 'function': return 'function';
  }
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'map';
  if (v instanceof Set) return 'set';
  if (v instanceof Date) return 'date';
  if (typeof v === 'object') return 'object';
  return 'opaque';
}

/** Sorted key list with shallow kinds — the shape identity used for matching. */
function shallowSig(obj: Record<string, unknown>): string {
  return Object.keys(obj).sort().map((k) => `${k}:${baseKind(obj[k])}`).join(';');
}

interface RecFind { path: string; depth: number; viaKey: string | null; obj: Record<string, unknown>; hash: string }

function pascal(s: string): string {
  const ident = s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase());
  const safe = /^[A-Za-z]/.test(ident) ? ident : `Unit${ident}`;
  return safe[0]!.toUpperCase() + safe.slice(1);
}

function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ');
}

function findSelfRef(values: unknown[]): { find: RecFind | null; visited: number; maxDepth: number } {
  const state = { find: null as RecFind | null, visited: 0, maxDepth: 0 };
  const seen = new Set<unknown>(); // cycle-guard: never revisit the same object
  const walk = (v: unknown, depth: number, path: string, sigStack: string[], viaKey: string | null): void => {
    if (state.find !== null || depth > MAX_DEPTH || state.visited > 2048) return;
    if (typeof v !== 'object' || v === null) return;
    if (seen.has(v)) return;
    seen.add(v);
    state.visited++;
    if (depth > state.maxDepth) state.maxDepth = depth;
    if (Array.isArray(v)) {
      for (const e of v.slice(0, 32)) walk(e, depth + 1, `${path}[]`, sigStack, viaKey);
      return;
    }
    if (v instanceof Map) {
      let n = 0;
      for (const [k, val] of v) {
        if (n++ >= 32) break;
        walk(k, depth + 1, `${path}{k}`, sigStack, null);
        walk(val, depth + 1, `${path}{v}`, sigStack, null);
      }
      return;
    }
    if (v instanceof Set) {
      let n = 0;
      for (const e of v) {
        if (n++ >= 32) break;
        walk(e, depth + 1, `${path}{s}`, sigStack, null);
      }
      return;
    }
    if (!isPlainObj(v)) return;
    const sig = shallowSig(v);
    if (sigStack.includes(sig)) {
      state.find = { path, depth, viaKey, obj: v, hash: fnv1aHex(sig) };
      return;
    }
    for (const [k, child] of Object.entries(v).slice(0, 32)) {
      const nextVia = child !== null && typeof child === 'object'
        && (Array.isArray(child) || child instanceof Map || child instanceof Set) ? k : null;
      walk(child, depth + 1, `${path}.${k}`, [...sigStack, sig], nextVia);
    }
  };
  for (const v of values) walk(v, 0, '$', [], null);
  return { find: state.find, visited: state.visited, maxDepth: state.maxDepth };
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Recursive shape inference',
  description:
    'Detects self-referential evidence shapes (children arrays containing the parent shape) and appends recursive type suggestions in a marker report with depth and cycle-guard stats.',
  transform(source, evidence, ctx) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const lines: string[] = [
      `/** recursive shape inference — self-referential detection, depth-scan to ${MAX_DEPTH}, identity cycle-guard active */`,
    ];
    let detected = 0;
    let visitedTotal = 0;
    for (const u of units) {
      const { find, visited, maxDepth } = findSelfRef(u.values);
      visitedTotal += visited;
      if (!find) continue;
      detected++;
      const name = `${pascal(u.unit)}Node`;
      const tail = find.path.split('.').pop() ?? '';
      const refKey = find.viaKey ?? tail.replace(/[[\]{}$]/g, '').replace(/^(k|v|s)$/, '');
      const isRefArray = find.viaKey !== null || find.path.includes('[]');
      const parts = find.obj ? Object.keys(find.obj).slice(0, 12).map((k) => {
        if (k === refKey) return `${k}: ${isRefArray ? `${name}[]` : name}`;
        return `${k}: ${oneLine(ctx.inferType([find.obj![k]]).tsType)}`;
      }) : [];
      lines.push(`// ${u.unit}: self-referential shape ${find.hash} at depth ${find.depth} (path ${find.path})${refKey ? ` — ref key '${refKey}'` : ''}`);
      lines.push(`//   suggested: type ${name} = { ${parts.join('; ')}${Object.keys(find.obj).length > 12 ? ` /* +${Object.keys(find.obj).length - 12} more */` : ''} }`);
      lines.push(`//   depth-scan for this unit: max depth ${maxDepth}, ${visited} node(s) visited`);
    }
    if (!detected) {
      lines.push(`// no self-referential shapes detected (${visitedTotal} node(s) visited across ${units.length} unit(s))`);
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-recursive-infer',
  name: 'Recursive Shape Inference',
  category: 'port',
  description:
    'Detects self-referential object shapes in decoded evidence and appends recursive type suggestions (Tree-like children patterns) with depth-scan and cycle-guard statistics.',
  keywords: ['recursive', 'self-reference', 'tree', 'cycle', 'port'],
  features: [
    { id: 'port-recursive-infer:self-ref-detect', name: 'Self-reference detection', description: 'A nested object whose sorted key:kind signature matches any ancestor signature marks the unit self-referential.', kind: 'detector' },
    { id: 'port-recursive-infer:recursion-emit', name: 'Recursion emit', description: 'A suggested `type <Unit>Node = { ...; children: <Unit>Node[] }` is emitted with the referencing key typed recursively.', kind: 'transform' },
    { id: 'port-recursive-infer:depth-scan', name: 'Depth scan', description: 'The walk descends at most 6 levels and reports the maximum depth and node count visited per unit.', kind: 'utility' },
    { id: 'port-recursive-infer:cycle-guard', name: 'Cycle guard', description: 'Object identity tracking prevents infinite loops on cyclic decoded values and repeated shared references.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
