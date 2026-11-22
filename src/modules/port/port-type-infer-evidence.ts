import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-type-infer-evidence — infers input/output types for every recorded
 * unit from decoded case values (lossless core serializer + ctx.inferType)
 * and appends them as a marker block of real `export type` aliases. Uses
 * marker id `port-type-infer` and a name-existence check so the emitted
 * aliases never duplicate the core `port:types` block or hand-written types.
 */
const MARKER_ID = 'port-type-infer:types';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface UnitAgg { unit: string; inputs: unknown[]; outputs: unknown[]; count: number }

function pascal(s: string): string {
  const ident = s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase());
  const safe = /^[A-Za-z]/.test(ident) ? ident : `Unit${ident}`;
  return safe[0]!.toUpperCase() + safe.slice(1);
}

/** Group recorded cases per unit and decode inputs/outputs losslessly. */
function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, inputs: [], outputs: [], count: 0 };
    agg.count++;
    if (c.input !== undefined) {
      try { agg.inputs.push(ser.decode(c.input)); } catch { /* undecodable case input skipped */ }
    }
    if (c.output !== undefined) {
      try { agg.outputs.push(ser.decode(c.output)); } catch { /* undecodable case output skipped */ }
    }
    map.set(c.unit, agg);
  }
  return [...map.values()];
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Evidence type inference',
  description:
    'Appends marker-id port-type-infer type aliases derived from decoded recorded cases, deduplicating against type declarations already present in the file (core port:types or hand-written).',
  transform(source, evidence, ctx) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const emitted: string[] = [];
    const deduped: string[] = [];
    const usedNames = new Set<string>();
    for (const u of units) {
      const base = pascal(u.unit);
      let name = base;
      for (let n = 2; usedNames.has(name); n++) name = `${base}${n}`;
      usedNames.add(name);
      // dedupe-ids: skip units whose Input/Output aliases already exist anywhere in the file
      const hasInput = new RegExp(`(?:export\\s+)?type\\s+${base}Input\\b`).test(source);
      const hasOutput = new RegExp(`(?:export\\s+)?type\\s+${base}Output\\b`).test(source);
      if (hasInput && hasOutput) { deduped.push(u.unit); continue; }
      const inputType = u.inputs.length ? ctx.inferType(u.inputs, { maxUnionWidth: 6 }).tsType : 'unknown';
      const outputType = u.outputs.length ? ctx.inferType(u.outputs, { maxUnionWidth: 6 }).tsType : 'unknown';
      if (!hasInput) emitted.push(`export type ${name}Input = ${inputType};`);
      if (!hasOutput) emitted.push(`export type ${name}Output = ${outputType};`);
    }
    const lines: string[] = [
      `/** port-type-infer evidence types — ${units.length} unit(s), ${evidence.cases.length} case(s);`,
      ` *  marker id is distinct from core port:types so blocks never collide. Inputs and outputs are`,
      ` *  decoded with the lossless core serializer, types inferred via ctx.inferType. */`,
    ];
    if (emitted.length) {
      lines.push(...emitted);
    } else {
      lines.push('// every unit already has Input/Output type declarations in this file — nothing emitted (dedupe-ids)');
    }
    if (deduped.length) lines.push(`// deduped against existing declarations: ${deduped.join(', ')}`);
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-type-infer-evidence',
  name: 'Evidence Type Inference',
  category: 'port',
  description:
    'Infers per-unit input and output types from decoded recorded evidence and appends real export-type aliases in a reversible marker block, deduplicated against existing declarations.',
  keywords: ['types', 'inference', 'evidence', 'port'],
  features: [
    { id: 'port-type-infer-evidence:input-infer', name: 'Input inference', description: 'Decoded case inputs per unit are run through ctx.inferType (maxUnionWidth 6) to produce the <Unit>Input alias.', kind: 'transform' },
    { id: 'port-type-infer-evidence:output-infer', name: 'Output inference', description: 'Decoded observed outputs per unit produce the <Unit>Output alias; units with no decoded outputs fall back to unknown.', kind: 'transform' },
    { id: 'port-type-infer-evidence:decode-evidence', name: 'Evidence decoding', description: 'Cases are grouped per unit and decoded via createSerializer from codecs-core (the same lossless wire format used by record/replay).', kind: 'transform' },
    { id: 'port-type-infer-evidence:dedupe-ids', name: 'Dedupe ids', description: 'Marker id port-type-infer plus a source-wide type-name check keeps emitted aliases from duplicating core port:types or hand-written types; name collisions get numeric suffixes.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
