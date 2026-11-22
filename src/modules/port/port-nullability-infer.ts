import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-nullability-infer — scans decoded evidence values per unit for null
 * and undefined presence and appends a reversible marker block documenting
 * per-unit nullability verdicts (nullable | undefined-able | strict) with
 * per-verdict case and value counts.
 */
const MARKER_ID = 'port-nullability-infer:nullability';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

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

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Nullability inference',
  description:
    'Scans decoded evidence values per unit for null/undefined and appends a verdict table (nullable | undefined-able | strict) with null/undefined occurrence counts and case counts.',
  transform(source, evidence) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const rows: string[] = [];
    let nullable = 0;
    let undefable = 0;
    let strict = 0;
    for (const u of units) {
      let nulls = 0;
      let undefs = 0;
      for (const v of u.values) {
        if (v === null) nulls++;
        else if (v === undefined) undefs++;
      }
      const verdict = nulls > 0 ? 'nullable' : undefs > 0 ? 'undefined-able' : 'strict';
      if (verdict === 'nullable') nullable++;
      else if (verdict === 'undefined-able') undefable++;
      else strict++;
      rows.push(`// | ${u.unit} | ${verdict} | ${nulls} | ${undefs} | ${u.values.length} | ${u.count} |`);
    }
    const totalValues = units.reduce((a, u) => a + u.values.length, 0);
    const lines: string[] = [
      `/** nullability verdicts — ${units.length} unit(s), ${evidence.cases.length} case(s), ${totalValues} decoded value(s) scanned (top-level inputs + outputs) */`,
      `// summary: ${nullable} nullable, ${undefable} undefined-able, ${strict} strict (null dominates undefined when both occur)`,
      '// | unit | verdict | null | undefined | values | cases |',
      ...rows,
    ];
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-nullability-infer',
  name: 'Nullability Inference',
  category: 'port',
  description:
    'Decodes recorded case values per unit, counts null/undefined occurrences, and appends a marker-block verdict table guiding where null checks and optional types are required.',
  keywords: ['nullability', 'null', 'undefined', 'evidence', 'port'],
  features: [
    { id: 'port-nullability-infer:null-detect', name: 'Null detection', description: 'Any decoded null input or output marks the unit nullable; the exact null count is reported per unit.', kind: 'detector' },
    { id: 'port-nullability-infer:undefined-detect', name: 'Undefined detection', description: 'Decoded undefined values (including encoded undefined inputs) mark the unit undefined-able with per-unit counts.', kind: 'detector' },
    { id: 'port-nullability-infer:verdict-table', name: 'Verdict table', description: 'Each unit gets one verdict — nullable, undefined-able, or strict — emitted as a markdown-style table inside the marker block.', kind: 'transform' },
    { id: 'port-nullability-infer:case-counts', name: 'Case counts', description: 'Every row carries the number of decoded values scanned and the number of recorded cases behind the verdict, so coverage is auditable.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
