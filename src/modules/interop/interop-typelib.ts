import type { Module, PortTransform } from '../../types.js';

/**
 * interop-typelib — reads an embedded single-line `ta-typelib` JSON catalog
 * comment from the ported source and appends a comment-fenced `.d.ts`
 * printed by a small declaration-writer API: structs and enums with JSDoc,
 * `$ref`-style cross-references resolved against the emitted ids
 * (unresolved refs stay `unknown` with a note), and duplicate type ids
 * merged with field-union and conflicting-scalar union semantics.
 */

interface TypelibField { name: string; type: string; doc?: string; optional?: boolean }
interface TypelibType { id: string; kind: 'struct' | 'enum' | 'alias'; fields?: TypelibField[]; values?: string[]; alias?: string; doc?: string }

const TYPELIB_LINE = /\/\*\s*ta-typelib:\s*(\{.*\})\s*\*\//;

const TS_TYPES: Record<string, string> = {
  f64: 'number', f32: 'number', i8: 'number', u8: 'number', i16: 'number', u16: 'number',
  i32: 'number', u32: 'number', i64: 'bigint', u64: 'bigint', bool: 'boolean',
  string: 'string', bytes: 'Uint8Array', date: 'Date', void: 'void', any: 'unknown',
};

function renderType(raw: string, ids: Set<string>): string {
  const t = raw.trim();
  const direct = TS_TYPES[t.toLowerCase()];
  if (direct !== undefined) return direct;
  const ref = /^ref:([A-Za-z_$][A-Za-z0-9_$]*)$/.exec(t);
  if (ref) return ids.has(ref[1] ?? '') ? (ref[1] ?? 'unknown') : `unknown /* unresolved ref: ${ref[1] ?? t} */`;
  if (/\[\]$/.test(t)) return `${renderType(t.slice(0, -2), ids)}[]`;
  return t;
}

function isScalar(ts: string): boolean {
  return ['number', 'bigint', 'boolean', 'string'].includes(ts);
}

function mergeTypes(a: TypelibType, b: TypelibType): TypelibType {
  const merged: TypelibType = { ...a, doc: b.doc ?? a.doc };
  if (a.kind === 'struct' && b.kind === 'struct') {
    const fields = [...(a.fields ?? [])];
    for (const bf of b.fields ?? []) {
      const existing = fields.find((f) => f.name === bf.name);
      if (!existing) fields.push(bf);
      else {
        existing.optional = existing.optional || bf.optional;
        existing.doc = bf.doc ?? existing.doc;
        const existingTs = TS_TYPES[(existing.type ?? '').toLowerCase()] ?? existing.type;
        const bfTs = TS_TYPES[(bf.type ?? '').toLowerCase()] ?? bf.type;
        if (existingTs !== undefined && bfTs !== undefined && existingTs !== bfTs && isScalar(existingTs) && isScalar(bfTs)) {
          existing.type = `${existing.type}|${bf.type}`;
        }
      }
    }
    merged.fields = fields;
  }
  if (a.kind === 'enum' && b.kind === 'enum') merged.values = [...new Set([...(a.values ?? []), ...(b.values ?? [])])];
  if (b.alias !== undefined) merged.alias = b.alias;
  return merged;
}

function printType(t: TypelibType, ids: Set<string>): string[] {
  const out: string[] = [];
  if (t.doc) out.push(`/** ${t.doc} */`);
  if (t.kind === 'struct') {
    out.push(`export interface ${t.id} {`);
    for (const f of t.fields ?? []) {
      if (f.doc) out.push(`  /** ${f.doc} */`);
      out.push(`  ${f.name}${f.optional ? '?' : ''}: ${renderType(f.type, ids)};`);
    }
    out.push('}');
  } else if (t.kind === 'enum') {
    out.push(`export type ${t.id} = ${(t.values ?? ['unknown']).map((v) => `'${v}'`).join(' | ')};`);
  } else {
    out.push(`export type ${t.id} = ${renderType(t.alias ?? 'unknown', ids)};`);
  }
  return out;
}

const transform: PortTransform = {
  id: 'interop-typelib:dts-printer',
  name: 'Typelib d.ts writer',
  description: 'Prints a .d.ts from an embedded ta-typelib JSON catalog — JSDoc, merged duplicate ids, and resolved cross-references.',
  transform(source) {
    const line = source.split('\n').find((l) => TYPELIB_LINE.test(l)) ?? null;
    const out: string[] = ['// no ta-typelib catalog found in this file — nothing to print'];
    if (line !== null) {
      const m = TYPELIB_LINE.exec(line);
      const catalog: { name?: unknown; types?: unknown } = m ? JSON.parse(m[1] ?? '{}') : {};
      const libName = typeof catalog.name === 'string' && catalog.name !== '' ? catalog.name : 'typelib';
      const rawTypes = Array.isArray(catalog.types) ? catalog.types : [];
      const byId = new Map<string, TypelibType>();
      const mergedIds: string[] = [];
      for (const rt of rawTypes) {
        const r = (typeof rt === 'object' && rt !== null ? rt : {}) as Record<string, unknown>;
        const id = typeof r.id === 'string' ? r.id : null;
        const kind = r.kind === 'struct' || r.kind === 'enum' || r.kind === 'alias' ? r.kind : 'alias';
        if (id === null) continue;
        const t: TypelibType = {
          id, kind,
          doc: typeof r.doc === 'string' ? r.doc : undefined,
          fields: Array.isArray(r.fields)
            ? r.fields.map((f) => (typeof f === 'object' && f !== null ? f : {}) as TypelibField)
            : undefined,
          values: Array.isArray(r.values) ? r.values.filter((v): v is string => typeof v === 'string') : undefined,
          alias: typeof r.alias === 'string' ? r.alias : undefined,
        };
        const prev = byId.get(id);
        if (prev) { byId.set(id, mergeTypes(prev, t)); mergedIds.push(id); } else byId.set(id, t);
      }
      const ids = new Set(byId.keys());
      out.length = 0;
      out.push(`// generated .d.ts for ${libName} — ${ids.size} type(s)${mergedIds.length > 0 ? `, ${mergedIds.length} duplicate id(s) merged: ${[...new Set(mergedIds)].join(', ')}` : ''}`);
      for (const t of byId.values()) out.push(...printType(t, ids));
      if (ids.size === 0) out.push('// ta-typelib catalog parsed but declared no types — nothing to print');
    }
    const lead = source === '' || source.endsWith('\n') ? '' : '\n';
    return `${source}${lead}// ta-typelib BEGIN\n${out.join('\n')}\n// ta-typelib END\n`;
  },
};

const m: Module = {
  id: 'interop-typelib',
  name: 'Typelib',
  category: 'interop',
  description: 'A d.ts writer for embedded typelib catalogs: pretty-printed interfaces/enums with JSDoc, duplicate ids merged (field union + scalar union), and ref: cross-references resolved to emitted type names.',
  keywords: ['typelib', 'dts', 'printer', 'jsdoc', 'merge', 'refs'],
  features: [
    { id: 'interop-typelib:printer', name: 'Declaration printer', description: 'The writer API renders struct kinds as `export interface`, enum kinds as string-literal unions, and alias kinds as `export type` aliases, with nested array suffix support.', kind: 'generator' },
    { id: 'interop-typelib:jsdoc', name: 'JSDoc passthrough', description: 'doc fields on types and fields become /** */ JSDoc comments immediately above the printed declaration they document.', kind: 'transform' },
    { id: 'interop-typelib:merge', name: 'Duplicate merge', description: 'Types declared under the same id are merged: fields union with later-wins docs/optionality, enums union their values, and conflicting scalar fields widen to a union type.', kind: 'utility' },
    { id: 'interop-typelib:refs', name: 'Ref resolution', description: 'ref:<Id> field types resolve to the emitted type name when present; unresolved refs print as `unknown` with an explicit unresolved-ref note.', kind: 'transform' },
  ],
  register(ctx) {
    try { ctx.registerPortTransform(transform); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
