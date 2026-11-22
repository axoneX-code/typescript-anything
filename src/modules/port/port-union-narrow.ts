import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-union-narrow — analyzes per-unit value unions wider than 4 kinds and
 * appends a narrowing analysis: which kinds occurred, per-kind sample counts,
 * and a suggested collapsed form capped at 4 kinds (cap-4 policy).
 */
const MARKER_ID = 'port-union-narrow:unions';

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
  if (v instanceof RegExp) return 'regexp';
  if (v instanceof Error) return 'error';
  if (typeof v === 'object') return 'object';
  return 'opaque';
}

const CAP = 4;

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Union narrowing analysis',
  description:
    'For per-unit unions wider than 4 kinds, appends a marker block with the kind histogram, per-kind sample counts, and a cap-4 collapsed-form suggestion.',
  transform(source, evidence) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const detail: string[] = [];
    let widest = 0;
    let wideUnions = 0;
    for (const u of units) {
      for (const role of ['input', 'output'] as const) {
        const values = role === 'input' ? u.inputs : u.outputs;
        if (!values.length) continue;
        const counts = new Map<string, number>();
        for (const v of values) {
          const k = baseKind(v);
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
        const width = counts.size;
        widest = Math.max(widest, width);
        if (width <= CAP) continue;
        wideUnions++;
        const ranked = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
        const histogram = ranked.map(([k, n]) => `${k}(${n})`).join(' ');
        const kept = ranked.slice(0, CAP).map(([k]) => k);
        const widened = width - CAP;
        detail.push(`// ${u.unit} (${role}): union width ${width} over ${values.length} value(s) — kinds: ${histogram}`);
        detail.push(`//   cap-4 collapse: ${kept.join(' | ')} /* +${widened} kind(s) widened to unknown */`);
      }
    }
    const lines: string[] = [
      `/** union narrowing analysis — ${units.length} unit(s), cap-${CAP} policy; unions wider than ${CAP} kinds get a collapse suggestion */`,
    ];
    if (detail.length) {
      lines.push(`// ${wideUnions} wide union(s) detected (widest: ${widest} kinds) — collapse suggestions below`);
      lines.push(...detail);
    } else {
      lines.push(`// all observed unions within cap-${CAP} (widest: ${widest || 'n/a'} kinds) — no narrowing needed`);
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-union-narrow',
  name: 'Union Narrowing',
  category: 'port',
  description:
    'Detects per-unit evidence unions wider than four kinds, reports per-kind sample counts, and suggests collapsed TypeScript forms under the cap-4 policy.',
  keywords: ['union', 'narrowing', 'width', 'port'],
  features: [
    { id: 'port-union-narrow:width-analysis', name: 'Width analysis', description: 'Distinct kind counts are computed per unit and per role (input/output) from decoded evidence values.', kind: 'detector' },
    { id: 'port-union-narrow:kind-counts', name: 'Kind counts', description: 'Every wide union lists its kinds with per-kind sample counts, sorted by frequency then name for determinism.', kind: 'transform' },
    { id: 'port-union-narrow:collapse-suggest', name: 'Collapse suggestion', description: 'A collapsed form keeps the four most frequent kinds and widens the remainder to unknown, emitted as a comment suggestion.', kind: 'transform' },
    { id: 'port-union-narrow:cap-4', name: 'Cap 4', description: 'The cap-4 threshold gates all analysis: unions of four or fewer kinds are summarized as within-policy.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
