import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-tuple-infer — detects arrays of consistent fixed length across
 * samples with per-index stable kinds and emits tuple type suggestions
 * ([A, B]) in a marker report backed by evidence counts.
 */
const MARKER_ID = 'port-tuple-infer:tuples';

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

function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ');
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Tuple inference',
  description:
    'Detects arrays of consistent fixed length (2..8, at least two samples) with per-index stable kinds and emits tuple type suggestions with evidence counts.',
  transform(source, evidence, ctx) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const lines: string[] = [
      `/** tuple inference — fixed-length arrays with per-index stable kinds; requires >=2 samples of the same length */`,
    ];
    let tuples = 0;
    for (const u of units) {
      const arrays = [...u.inputs, ...u.outputs].filter((v): v is unknown[] => Array.isArray(v));
      if (!arrays.length) continue;
      const byLen = new Map<number, unknown[][]>();
      for (const a of arrays) {
        const list = byLen.get(a.length) ?? [];
        list.push(a);
        byLen.set(a.length, list);
      }
      for (const [len, samples] of [...byLen.entries()].sort((a, b) => a[0] - b[0])) {
        if (len < 2 || len > 8 || samples.length < 2) continue;
        const indexTypes: string[] = [];
        const unstable: number[] = [];
        for (let i = 0; i < len; i++) {
          const elemsAt = samples.map((s) => s[i]).filter((e) => e !== undefined);
          if (new Set(elemsAt.map(baseKind)).size > 1) unstable.push(i);
          indexTypes.push(oneLine(ctx.inferType(elemsAt.length ? elemsAt : [null], { maxUnionWidth: 3 }).tsType));
        }
        if (!unstable.length) {
          tuples++;
          lines.push(
            `// ${u.unit}: fixed length ${len} across ${samples.length} array(s) (from ${u.count} case(s)) — stable per-index → tuple [${indexTypes.join(', ')}]`,
          );
        } else {
          lines.push(
            `// ${u.unit}: fixed length ${len} ×${samples.length} — unstable at index(es) ${unstable.join(',')} → keep array type, not tuple`,
          );
        }
      }
    }
    if (!tuples) lines.push(`// no stable fixed-length tuple candidates (arrays scanned across ${units.length} unit(s))`);
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-tuple-infer',
  name: 'Tuple Inference',
  category: 'port',
  description:
    'Finds arrays of consistent fixed length with per-index stable kinds across samples and appends tuple type suggestions with per-unit evidence counts.',
  keywords: ['tuple', 'array', 'fixed-length', 'port'],
  features: [
    { id: 'port-tuple-infer:fixed-length-detect', name: 'Fixed-length detection', description: 'Arrays are grouped per unit by exact length; lengths 2..8 observed in at least two samples become tuple candidates.', kind: 'detector' },
    { id: 'port-tuple-infer:per-index-kinds', name: 'Per-index kinds', description: 'For every candidate index, the observed element kinds are compared across all samples of that length.', kind: 'detector' },
    { id: 'port-tuple-infer:tuple-emit', name: 'Tuple emit', description: 'Stable candidates emit a [A, B] suggestion where each position is inferred from all elements observed at that index.', kind: 'transform' },
    { id: 'port-tuple-infer:stability-check', name: 'Stability check', description: 'Any index with more than one observed kind marks the candidate unstable and it is rejected with the offending indices listed.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
