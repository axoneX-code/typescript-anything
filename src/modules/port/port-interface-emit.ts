import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';
import { fnv1aHex } from '../../util.js';

/**
 * port-interface-emit — builds interface sketches from decoded plain-object
 * outputs, deduped by a shape hash (sorted key:type signature), and appends
 * them as commented TypeScript interfaces named I<ShapeHash>.
 */
const MARKER_ID = 'port-interface-emit:interfaces';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface UnitAgg { unit: string; outputs: unknown[]; count: number }

function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, outputs: [], count: 0 };
    agg.count++;
    if (c.output !== undefined) {
      try { agg.outputs.push(ser.decode(c.output)); } catch { /* skip undecodable output */ }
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

/** Provisional signature: sorted key list with shallow kinds — grouping key. */
function shallowSig(obj: Record<string, unknown>): string {
  return Object.keys(obj).sort().map((k) => `${k}:${baseKind(obj[k])}`).join(';');
}

function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ');
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Interface sketch emitter',
  description:
    'From decoded object outputs, builds interface sketches deduped by shape hash and appends them as commented TypeScript interfaces named I<ShapeHash> in a marker block.',
  transform(source, evidence, ctx) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const groups = new Map<string, { objects: Record<string, unknown>[]; units: string[] }>();
    for (const u of units) {
      for (const v of u.outputs) {
        if (!isPlainObj(v)) continue;
        const sig = shallowSig(v);
        const g = groups.get(sig) ?? { objects: [], units: [] };
        g.objects.push(v);
        if (!g.units.includes(u.unit)) g.units.push(u.unit);
        groups.set(sig, g);
      }
    }
    // merge provisional groups into final shapes deduped by shape hash
    const shapes = new Map<string, { objects: number; units: string[]; keys: string[]; types: string[] }>();
    for (const g of groups.values()) {
      if (!g.objects.length) continue;
      const keys = Object.keys(g.objects[0]!).sort();
      const types = keys.map((k) => oneLine(ctx.inferType(g.objects.map((o) => o[k]), { maxUnionWidth: 4 }).tsType));
      const finalSig = keys.map((k, i) => `${k}:${types[i]}`).join(';');
      const hash = fnv1aHex(finalSig);
      const s = shapes.get(hash) ?? { objects: 0, units: [], keys, types };
      s.objects += g.objects.length;
      for (const un of g.units) {
        if (!s.units.includes(un)) s.units.push(un);
      }
      shapes.set(hash, s);
    }
    const lines: string[] = [
      `/** interface sketches from decoded object outputs — ${shapes.size} distinct shape(s) after shape-hash dedupe */`,
    ];
    if (!shapes.size) {
      lines.push('// no plain-object outputs recorded — nothing to sketch');
    } else {
      for (const [hash, s] of shapes) {
        lines.push(`// export interface I${hash} { // ${s.objects} object(s), units: ${s.units.join(', ') || 'n/a'}`);
        for (let i = 0; i < s.keys.length; i++) {
          const kn = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(s.keys[i]!) ? s.keys[i]! : JSON.stringify(s.keys[i]);
          lines.push(`//   ${kn}: ${s.types[i]};`);
        }
        lines.push('// }');
      }
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-interface-emit',
  name: 'Interface Sketch Emitter',
  category: 'port',
  description:
    'Builds interface sketches (key: type maps) from decoded object outputs, deduplicates them by shape hash, and appends commented I<ShapeHash> interfaces in a reversible marker block.',
  keywords: ['interface', 'shape', 'hash', 'object', 'port'],
  features: [
    { id: 'port-interface-emit:shape-hash', name: 'Shape hash', description: 'A sorted key:type signature is hashed with fnv1a to identify each distinct output shape, merging same-shape groups regardless of provenance.', kind: 'utility' },
    { id: 'port-interface-emit:iface-emit', name: 'Interface emit', description: 'Each shape is emitted as a commented TypeScript interface named I<ShapeHash> with observation counts and contributing units.', kind: 'transform' },
    { id: 'port-interface-emit:key-type-map', name: 'Key-type map', description: 'Per-key types are inferred across every object sharing the shape (not per single object), so unions reflect all observed values.', kind: 'transform' },
    { id: 'port-interface-emit:dedupe-shapes', name: 'Dedupe shapes', description: 'Provisional shallow-kind groups that collapse to the same final key:type signature merge under one hash; non-identifier keys are JSON-quoted.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
