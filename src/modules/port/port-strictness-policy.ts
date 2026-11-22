import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-strictness-policy — appends a marker block declaring the strictness
 * policy for the ported file: noImplicitAny implication notes, unknown-first
 * guidance, and null-check requirements recomputed quickly from the
 * evidence (per-unit null/undefined presence).
 */
const MARKER_ID = 'port-strictness-policy:policy';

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
  name: 'Strictness policy declaration',
  description:
    'Appends a marker block declaring the file-level strictness policy: noImplicitAny notes, unknown-first guidance, and null-check requirements derived from per-unit evidence nullability.',
  transform(source, evidence) {
    const units = evidence.cases.length ? aggregate(evidence.cases) : [];
    const guards: string[] = [];
    let strictCount = 0;
    for (const u of units) {
      let nulls = 0;
      let undefs = 0;
      let total = 0;
      for (const v of u.values) {
        total++;
        if (v === null) nulls++;
        else if (v === undefined) undefs++;
      }
      if (nulls || undefs) {
        const bits: string[] = [];
        if (nulls) bits.push(`${nulls}/${total} value(s) null`);
        if (undefs) bits.push(`${undefs}/${total} undefined`);
        guards.push(`//   ${u.unit}: ${bits.join(', ')} → guard before property access${nulls ? ' (nullable)' : ' (undefined-able)'}`);
      } else {
        strictCount++;
      }
    }
    const lines: string[] = [
      `/** strictness policy for ${evidence.file} — engine defaults plus evidence-derived requirements */`,
      `// policy: noImplicitAny is assumed — every inferred signature carries explicit types; anything unconstrained must be 'unknown', never 'any'`,
      `// policy: unknown-first — accept 'unknown' at function boundaries and narrow with guards before use; avoid 'as' casts on evidence values`,
    ];
    if (!units.length) {
      lines.push('// null guards: no recorded cases — assume nullable at every boundary until evidence proves otherwise');
    } else {
      lines.push(`// null guards (recomputed from ${units.length} unit(s) / ${evidence.cases.length} case(s)):`);
      lines.push(...(guards.length ? guards : [`//   none required — all ${strictCount} unit(s) observed strict (no null/undefined in inputs or outputs)`]));
      if (guards.length && strictCount > 0) {
        lines.push(`//   (${strictCount} unit(s) observed strict — keep their signatures non-optional)`);
      }
    }
    lines.push(`// strict notes: run with strict mode on; declare explicit return types on exports; guard array indexing; re-record after edits so this policy recomputes`);
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-strictness-policy',
  name: 'Strictness Policy',
  category: 'port',
  description:
    'Appends a marker block declaring the strictness policy for the ported file: noImplicitAny implication notes, unknown-first guidance, null-check requirements recomputed from evidence, and strict-mode notes.',
  keywords: ['strict', 'policy', 'unknown', 'null-check', 'port'],
  features: [
    { id: 'port-strictness-policy:policy-declare', name: 'Policy declare', description: 'A three-part policy header (noImplicitAny, unknown-first, null guards) is declared per ported file inside a reversible marker block.', kind: 'policy' },
    { id: 'port-strictness-policy:unknown-first', name: 'Unknown first', description: 'Guidance mandates unknown over any at function boundaries with guard-based narrowing and no evidence-value casts.', kind: 'policy' },
    { id: 'port-strictness-policy:null-guard-note', name: 'Null guard notes', description: 'Per-unit null/undefined occurrence ratios are recomputed from decoded evidence and drive explicit guard requirements per unit.', kind: 'transform' },
    { id: 'port-strictness-policy:strict-notes', name: 'Strict notes', description: 'Files with no nullability evidence default to guarded boundaries, and strict-observed units are kept non-optional; strict-mode usage notes are appended.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
