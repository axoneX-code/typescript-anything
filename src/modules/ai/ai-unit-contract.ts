import { createHash } from 'node:crypto';
import type { Module, PortTransform, TypeSketch } from '../../types.js';

/**
 * ai-unit-contract — a port transform that derives a typed input/output
 * contract per unit from the recorded evidence: TS type aliases inferred
 * through the port context, JSON-schema fragments for the same shapes, and a
 * sha256-pinned version, all inside a reversible marker block.
 */

const MARKER_ID = 'ai-unit-contract:v1';

function markBegin(): string {
  return `// >>> typescript-anything: ${MARKER_ID} >>>`;
}

function markEnd(): string {
  return `// <<< typescript-anything: ${MARKER_ID} <<<`;
}

function pascal(s: string): string {
  const ident = s.replace(/[^A-Za-z0-9]+(.)?/g, (_m, c: string | undefined) => (c ?? '').toUpperCase());
  const safe = /^[A-Za-z]/.test(ident) ? ident : `Unit${ident}`;
  return safe[0]!.toUpperCase() + safe.slice(1);
}

/** TypeSketch.kind -> JSON-schema fragment (honest, shallow). */
function schemaFor(sketch: TypeSketch): Record<string, unknown> {
  switch (sketch.kind) {
    case 'primitive':
      return { type: 'string', note: `primitive: ${sketch.tsType}` };
    case 'array':
      return { type: 'array', items: {} };
    case 'map':
      return { type: 'object', additionalProperties: true };
    case 'set':
      return { type: 'array', uniqueItems: true, note: 'set' };
    case 'tuple':
      return { type: 'array', note: `tuple: ${sketch.tsType}` };
    case 'object':
      return { type: 'object' };
    case 'function':
      return { type: 'string', note: 'callable' };
    default:
      return { tsType: sketch.tsType };
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? 'null';
  } catch {
    return '"(unserializable)"';
  }
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Unit contract emitter',
  description:
    'Appends a reversible marker block holding the evidence-derived unit contract: inferred TS input/output aliases, JSON-schema fragments for the same shapes, and a sha256-pinned contract version.',
  transform(source, evidence, ctx) {
    const cases = evidence.cases.filter((c) => c.unit === evidence.unit || evidence.unit === '*');
    if (cases.length === 0) return source;
    const inputs: unknown[] = [];
    const outputs: unknown[] = [];
    for (const c of cases) {
      if (c.input !== undefined) inputs.push(c.input);
      if (c.output !== undefined) outputs.push(c.output);
    }
    if (inputs.length === 0 && outputs.length === 0) return source;
    const inSketch: TypeSketch = inputs.length > 0 ? ctx.inferType(inputs, { maxUnionWidth: 5 }) : { kind: 'opaque', tsType: 'unknown' };
    const outSketch: TypeSketch = outputs.length > 0 ? ctx.inferType(outputs, { maxUnionWidth: 5 }) : { kind: 'opaque', tsType: 'unknown' };
    const version = `uc1-${createHash('sha256').update(`${inSketch.tsType}|${outSketch.tsType}`).digest('hex').slice(0, 12)}`;
    const name = pascal(evidence.unit === '*' ? evidence.file : evidence.unit);
    const lines: string[] = [
      markBegin(),
      `/** Unit contract for '${evidence.unit === '*' ? evidence.file : evidence.unit}' — version ${version}, derived from ${cases.length} recorded case(s). */`,
      `export type ${name}ContractInput = ${inSketch.tsType};`,
      `export type ${name}ContractOutput = ${outSketch.tsType};`,
      `// input  JSON-schema: ${safeJson(schemaFor(inSketch))}`,
      `// output JSON-schema: ${safeJson(schemaFor(outSketch))}`,
      `// contract version pin: ${version} (sha256 over the inferred input|output type text)`,
      markEnd(),
    ];
    const lead = source === '' || source.endsWith('\n') ? '' : '\n';
    return `${source}${lead}${lines.join('\n')}\n`;
  },
};

const m: Module = {
  id: 'ai-unit-contract',
  name: 'Unit Contract',
  category: 'ai',
  description:
    'Derives a typed input/output contract per unit from recorded evidence during `ta port`: inferred TS aliases, matching JSON-schema fragments, and a sha256-pinned version inside a reversible marker block.',
  keywords: ['contract', 'types', 'schema', 'evidence', 'port'],
  features: [
    { id: 'ai-unit-contract:shape-infer', name: 'Shape infer', description: 'Input and output shapes are inferred through the port context over every recorded case for the unit (maxUnionWidth 5); no evidence means no contract block at all.', kind: 'transform' },
    { id: 'ai-unit-contract:json-schema-emit', name: 'JSON schema emit', description: 'The same sketches are mapped to JSON-schema fragments (object/array/map/set/tuple/primitive) and embedded as comment lines in the block.', kind: 'transform' },
    { id: 'ai-unit-contract:ts-emit', name: 'TS emit', description: 'Real `export type <Unit>ContractInput/Output` aliases are emitted inside the marker block so the port compiles against evidence-derived types.', kind: 'transform' },
    { id: 'ai-unit-contract:version-pin', name: 'Version pin', description: 'The contract version is uc1-<sha256[:12]> over the inferred input|output type text — identical evidence yields an identical version.', kind: 'utility' },
  ],
  register(ctx) {
    try {
      ctx.registerPortTransform(transform);
    } catch (err) {
      ctx.log.warn(`ai-unit-contract: transform registration failed: ${String(err)}`);
    }
  },
};

export default m;
