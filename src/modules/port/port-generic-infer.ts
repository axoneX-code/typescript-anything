import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-generic-infer — detects array/collection homogeneity from decoded
 * evidence: homogeneous arrays get a T[] notation suggestion, Maps get
 * Map<K, V> key/value analysis, Sets get element analysis, and consistently
 * fixed-length arrays get a tuple notation check.
 */
const MARKER_ID = 'port-generic-infer:generics';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface UnitAgg { unit: string; inputs: unknown[]; outputs: unknown[]; count: number }

function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, inputs: [], outputs: [], count: 0 };
    agg.count++;
    if (c.input !== undefined) {
      try { agg.inputs.push(ser.decode(c.input)); } catch { /* skip undecodable input */ }
    }
    if (c.output !== undefined) {
      try { agg.outputs.push(ser.decode(c.output)); } catch { /* skip undecodable output */ }
    }
    map.set(c.unit, agg);
  }
  return [...map.values()];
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

/** Inferred type strings can be multi-line objects; comments need one line. */
function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ');
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Generic shape inference',
  description:
    'Analyzes decoded array/Map/Set evidence per unit and appends a marker block with homogeneity verdicts, T[] notation suggestions, Map<K,V> / Set<E> analyses, and tuple checks.',
  transform(source, evidence, ctx) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const lines: string[] = [
      `/** generic-shape inference — array/Map/Set evidence per unit: T[] notation, Map<K, V>, Set<E>, fixed-length tuple check */`,
    ];
    let found = 0;
    for (const u of units) {
      const arrays: unknown[][] = [];
      const maps: Map<unknown, unknown>[] = [];
      const sets: Set<unknown>[] = [];
      for (const v of [...u.inputs, ...u.outputs]) {
        if (Array.isArray(v)) arrays.push(v);
        else if (v instanceof Map) maps.push(v as Map<unknown, unknown>);
        else if (v instanceof Set) sets.push(v as Set<unknown>);
      }
      if (!arrays.length && !maps.length && !sets.length) continue;
      found++;
      if (arrays.length) {
        const elems = arrays.flat().slice(0, 256);
        const kinds = new Set(elems.map(baseKind));
        if (elems.length && kinds.size === 1) {
          const elemType = oneLine(ctx.inferType(elems, { maxUnionWidth: 4 }).tsType);
          lines.push(`// ${u.unit}: ${arrays.length} array(s), ${elems.length} element(s) homogeneous (${[...kinds][0]}) → ${elemType.includes(' ') ? `(${elemType})` : elemType}[]`);
        } else {
          lines.push(`// ${u.unit}: ${arrays.length} array(s) heterogeneous (${kinds.size} element kind(s)) → keep widened union element type`);
        }
        const byLen = new Map<number, unknown[][]>();
        for (const a of arrays) {
          const list = byLen.get(a.length) ?? [];
          list.push(a);
          byLen.set(a.length, list);
        }
        for (const [len, samples] of byLen) {
          if (len < 2 || len > 8 || samples.length < 2) continue;
          let stable = true;
          const indexTypes: string[] = [];
          for (let i = 0; i < len; i++) {
            const elemsAt = samples.map((s) => s[i]).filter((e) => e !== undefined);
            if (new Set(elemsAt.map(baseKind)).size > 1) stable = false;
            indexTypes.push(oneLine(ctx.inferType(elemsAt.length ? elemsAt : [null], { maxUnionWidth: 3 }).tsType));
          }
          lines.push(stable
            ? `// ${u.unit}: tuple check — len=${len} ×${samples.length} stable per-index → [${indexTypes.join(', ')}]`
            : `// ${u.unit}: tuple check — len=${len} ×${samples.length} unstable per-index → array, not tuple`);
        }
      }
      if (maps.length) {
        const keys: unknown[] = [];
        const vals: unknown[] = [];
        for (const mp of maps.slice(0, 64)) {
          for (const [k, v] of mp) { keys.push(k); vals.push(v); }
        }
        const kt = oneLine(ctx.inferType(keys.length ? keys : [null], { maxUnionWidth: 4 }).tsType);
        const vt = oneLine(ctx.inferType(vals.length ? vals : [null], { maxUnionWidth: 4 }).tsType);
        lines.push(`// ${u.unit}: ${maps.length} Map(s), ${keys.length} entr(y|ies) → Map<${kt}, ${vt}>`);
      }
      if (sets.length) {
        const items: unknown[] = [];
        for (const st of sets.slice(0, 64)) for (const e of st) items.push(e);
        const et = oneLine(ctx.inferType(items.length ? items : [null], { maxUnionWidth: 4 }).tsType);
        lines.push(`// ${u.unit}: ${sets.length} Set(s), ${items.length} element(s) → Set<${et}>`);
      }
    }
    if (!found) lines.push(`// no array/Map/Set evidence observed across ${units.length} unit(s)`);
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-generic-infer',
  name: 'Generic Shape Inference',
  category: 'port',
  description:
    'Detects array homogeneity, Map key/value types, Set element types, and fixed-length tuple patterns from decoded evidence, appending T[] / Map<K,V> / Set<E> suggestions in a marker block.',
  keywords: ['generics', 'array', 'map', 'set', 'tuple', 'port'],
  features: [
    { id: 'port-generic-infer:array-homog', name: 'Array homogeneity', description: 'Arrays whose elements share one base kind get an inferred element type in T[] notation; heterogeneous arrays are flagged to keep a widened union element type.', kind: 'transform' },
    { id: 'port-generic-infer:map-kv-infer', name: 'Map K/V inference', description: 'Observed Map keys and values are pooled per unit and inferred into a Map<K, V> suggestion.', kind: 'transform' },
    { id: 'port-generic-infer:set-elem-infer', name: 'Set element inference', description: 'Observed Set elements are pooled per unit and inferred into a Set<E> suggestion.', kind: 'transform' },
    { id: 'port-generic-infer:tuple-check', name: 'Tuple check', description: 'Arrays of one fixed length (2..8) observed at least twice are checked for per-index kind stability and either suggested as [A, B] tuples or rejected.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
