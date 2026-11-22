import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-skeleton-emit — scans the source for exported function names
 * (`export function X`) and appends a marker block containing the port
 * skeleton: for each export, a commented stub signature line (NOT code)
 * with inferred param/output types rendered as JSDoc, evidence-typed where
 * recorded cases exist for that unit.
 */
const MARKER_ID = 'port-skeleton-emit:skeleton';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

const EXPORT_FN_RE = /(?:^|\n)[ \t]*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/g;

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

/** Inferred types can be multi-line objects; comment lines need one line. */
function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ');
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Port skeleton emitter',
  description:
    'Emits a marker block containing commented stub signatures for every exported function, evidence-typed from decoded recorded cases where available.',
  transform(source, evidence, ctx) {
    const fns: Array<{ name: string; line: number }> = [];
    let m: RegExpExecArray | null;
    EXPORT_FN_RE.lastIndex = 0;
    while ((m = EXPORT_FN_RE.exec(source)) !== null) {
      const name = m[1] ?? '';
      if (!name) continue;
      const line = source.slice(0, m.index).split('\n').length;
      fns.push({ name, line });
    }
    const units = evidence.cases.length ? aggregate(evidence.cases) : [];
    const byUnit = new Map(units.map((u) => [u.unit, u]));
    const lines: string[] = [
      `/** port skeleton — commented stub signatures for ${fns.length} exported function(s), evidence-typed where recorded cases exist */`,
    ];
    if (!fns.length) lines.push('// no `export function` declarations detected — nothing to sketch');
    for (const fn of fns) {
      const u = byUnit.get(fn.name);
      const sketch: Array<{ name: string; type: string }> = [{ name: 'arg', type: 'unknown' }];
      let ret = 'unknown';
      if (u) {
        const arrays = u.inputs.filter((v): v is unknown[] => Array.isArray(v));
        if (arrays.length > 0 && arrays.length === u.inputs.length && arrays.some((a) => a.length > 1)) {
          // spread-style calls: decode yielded argument arrays — sketch one param per index
          const arity = Math.max(...arrays.map((a) => a.length));
          sketch.length = 0;
          for (let i = 0; i < arity; i++) {
            const elems = arrays.map((a) => a[i]).filter((e) => e !== undefined);
            sketch.push({ name: `p${i}`, type: oneLine(ctx.inferType(elems.length ? elems : [null], { maxUnionWidth: 4 }).tsType) });
          }
        } else if (u.inputs.length) {
          sketch[0] = { name: 'arg', type: oneLine(ctx.inferType(u.inputs, { maxUnionWidth: 6 }).tsType) };
        }
        if (u.outputs.length) ret = oneLine(ctx.inferType(u.outputs, { maxUnionWidth: 6 }).tsType);
      }
      const note = u ? `unit '${u.unit}', ${u.count} case(s)` : 'no recorded evidence — unknown';
      lines.push(`// ${fn.name} (line ${fn.line}, ${note}): stub signature derived from evidence (comment, not code):`);
      lines.push(`// /** ${sketch.map((p) => `@param {${p.type}} ${p.name}`).join(' ')} @returns {${ret}} */`);
      lines.push(`// export function ${fn.name}(${sketch.map((p) => `${p.name}: ${p.type}`).join(', ')}): ${ret};`);
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-skeleton-emit',
  name: 'Skeleton Emitter',
  category: 'port',
  description:
    'Appends a marker block with a ported-file skeleton: commented stub signature lines for each detected exported function, with inferred param and return types rendered as JSDoc from recorded evidence.',
  keywords: ['skeleton', 'signature', 'stub', 'jsdoc', 'port'],
  features: [
    { id: 'port-skeleton-emit:export-scan', name: 'Export scan', description: 'export / export default / async / generator function declarations are detected by regex with their 1-based line numbers.', kind: 'detector' },
    { id: 'port-skeleton-emit:signature-comments', name: 'Signature comments', description: 'Each export gets a commented `export function name(params): ret;` line — a signature comment, never executable code.', kind: 'transform' },
    { id: 'port-skeleton-emit:jsdoc-emit', name: 'JSDoc emit', description: 'A `@param`/`@returns` JSDoc line accompanies every signature; spread-style evidence produces one @param per argument index.', kind: 'transform' },
    { id: 'port-skeleton-emit:evidence-typed', name: 'Evidence-typed', description: 'Types come from the matching recorded unit via ctx.inferType over decoded cases; exports without evidence are typed unknown and marked as such.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
