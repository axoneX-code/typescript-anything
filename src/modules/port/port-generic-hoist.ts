import type { Module, PortTransform } from '../../types.js';

/**
 * port-generic-hoist — hoists inferred generics to declaration level: per
 * exported function, the encoded evidence inputs (spread-style argument
 * arrays) are sketched structurally per parameter index; parameter positions
 * whose observed kinds span multiple primitives (e.g. string|number) are
 * hoisted to shared type parameters `<T0 extends string | number>` instead
 * of a widened union, and the rendered generic declarations are appended in
 * a reversible marker block.
 */
const MARKER_ID = 'port-generic-hoist:hoist';

const markBegin = (id: string): string => `// >>> typescript-anything: ${id} >>>`;
const markEnd = (id: string): string => `// <<< typescript-anything: ${id} <<<`;

function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

const PRIMITIVES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'bigint', 'null', 'undefined']);

/** Structural sketch of an ENCODED evidence value; codec-wrapped values are opaque. */
function sketch(v: unknown, depth = 0): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'number':
    case 'string':
    case 'boolean':
    case 'bigint':
    case 'undefined':
      return typeof v;
  }
  if (depth >= 3) return 'deep';
  if (Array.isArray(v)) {
    const el = new Set(v.slice(0, 32).map((e) => sketch(e, depth + 1)));
    return el.size === 1 ? `${[...el][0]}[]` : '(mixed)[]';
  }
  if (typeof v === 'object') {
    const rec = v as Record<string, unknown>;
    if ('$codec' in rec) return 'opaque';
    return 'object';
  }
  return 'unknown';
}

/** True when every observed kind is a primitive (hoisting needs concrete primitives). */
const allPrimitive = (kinds: string[]): boolean => kinds.length > 0 && kinds.every((k) => PRIMITIVES.has(k));

interface UnitArgs { unit: string; cases: number; argKinds: Map<number, string[]> }

/** Per unit: argument arrays -> observed kind sets per parameter index. */
function argKindsOf(cases: ReadonlyArray<{ unit: string; input: unknown }>): UnitArgs[] {
  const map = new Map<string, { kinds: Map<number, Set<string>>; count: number }>();
  for (const c of cases) {
    if (typeof c.unit !== 'string' || !c.unit) continue;
    if (!Array.isArray(c.input)) continue; // spread-style evidence only
    const agg = map.get(c.unit) ?? { kinds: new Map<number, Set<string>>(), count: 0 };
    agg.count++;
    const args = c.input as unknown[];
    for (let i = 0; i < args.length && i < 16; i++) {
      const set = agg.kinds.get(i) ?? new Set<string>();
      set.add(sketch(args[i]));
      agg.kinds.set(i, set);
    }
    map.set(c.unit, agg);
  }
  return [...map.entries()].map(([unit, agg]) => ({
    unit,
    cases: agg.count,
    argKinds: new Map([...agg.kinds].map(([i, s]) => [i, [...s]])),
  }));
}

const EXPORT_FN_RE = /(?:^|\n)[ \t]*export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g;

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Generic hoister',
  description:
    'Hoists multi-kind parameter evidence to declaration-level type parameters: shared T extends <union> constraints per parameter position, rendered as commented generic declarations in a marker block.',
  transform(source, evidence) {
    const units = argKindsOf(evidence.cases);
    if (!units.length) {
      return appendMarked(source, MARKER_ID, [
        `/** generic hoist — no spread-style evidence (argument arrays) recorded; nothing to hoist */`,
        `// hoist: re-record with the recorder so parameter kinds can be pooled per exported function`,
      ]);
    }
    const byUnit = new Map(units.map((u) => [u.unit, u]));
    const fns: string[] = [];
    let m: RegExpExecArray | null;
    EXPORT_FN_RE.lastIndex = 0;
    while ((m = EXPORT_FN_RE.exec(source)) !== null) fns.push(m[1] ?? '');
    const out: string[] = [
      `/** generic hoist — inferred type parameters lifted to declarations from ${units.length} unit(s) of encoded evidence */`,
    ];
    let hoisted = 0;
    for (const name of fns) {
      const u = byUnit.get(name);
      if (!u) continue;
      // infer: observed kind sets per parameter index; only multi-kind primitive positions hoist
      const positions = [...u.argKinds.entries()]
        .filter(([, kinds]) => allPrimitive(kinds) && kinds.length >= 2)
        .map(([idx, kinds]) => ({ idx, kinds }));
      if (!positions.length) continue;
      hoisted++;
      // hoist: positions with identical kind sets share one type parameter
      const sigOf = (kinds: string[]): string => [...kinds].sort().join('|');
      const shared = new Map<string, string>();
      let t = 0;
      for (const p of positions) {
        const sig = sigOf(p.kinds);
        if (!shared.has(sig)) shared.set(sig, `T${t++}`);
      }
      const tParams = [...new Set(shared.values())].join(', ');
      const params = positions.map((p) => `p${p.idx}: ${shared.get(sigOf(p.kinds))}`).join(', ');
      out.push(`// hoisted: export function ${name}<${tParams}>(${params}): unknown`);
      for (const [sig, tp] of shared) {
        const group = positions.filter((p) => sigOf(p.kinds) === sig);
        const kinds = group[0]?.kinds ?? [];
        out.push(`// constraint ${tp}: observed ${kinds.join(' | ')} across ${u.cases} case(s) — narrower than unknown, wider than any single primitive`);
        const peers = group.map((p) => `p${p.idx}`).join(', ');
        out.push(`// render: ${name} parameter(s) ${peers} carry ${tp} — one type parameter per shared kind union, not a widened parameter union`);
      }
    }
    if (!hoisted) out.push(`// hoist: no parameter position showed multi-kind primitive evidence (${fns.length} exported function(s) checked) — keep concrete inferred types, no generics hoisted`);
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-generic-hoist',
  name: 'Generic Hoist',
  category: 'port',
  description: 'Hoists inferred generics to declarations: parameter positions whose recorded evidence spans multiple primitive kinds are lifted into shared type parameters with explicit constraints, rendered as commented generic declarations.',
  keywords: ['generic', 'hoist', 'type-parameter', 'constraint', 'evidence', 'port'],
  features: [
    { id: 'port-generic-hoist:infer', name: 'Kind inference', description: 'Encoded evidence inputs (spread-style argument arrays) are sketched structurally per parameter index; codec-wrapped values count as opaque and are excluded from hoisting.', kind: 'transform' },
    { id: 'port-generic-hoist:hoist', name: 'Type-parameter hoist', description: 'Parameter positions observing 2+ primitive kinds are hoisted to declaration-level type parameters; identical kind sets share a single T0/T1... parameter.', kind: 'transform' },
    { id: 'port-generic-hoist:constraints', name: 'Constraints', description: 'Every hoisted type parameter carries an explicit constraint rendered from the observed kind union, keeping it narrower than unknown and wider than any single primitive.', kind: 'policy' },
    { id: 'port-generic-hoist:render', name: 'Declaration render', description: 'The final generic declarations (export function name<T0, T1>(p0: T0, ...): unknown) are rendered as commented lines inside the reversible marker block.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
