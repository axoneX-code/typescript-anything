import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

interface FieldAcc {
  present: number;
  types: Set<string>;
  samples: unknown[];
}

interface FieldSketch { presence: number; optional: boolean; types: string[]; samples: unknown[] }

interface UnitAcc {
  cases: number;
  roots: Set<string>;
  fields: Map<string, FieldAcc>;
  nested: Map<string, FieldAcc>;
  arrMin: number | null;
  arrMax: number | null;
  elemTypes: Set<string>;
}

interface UnitSketch {
  cases: number;
  rootTypes: string[];
  fields: Record<string, FieldSketch>;
  nested: Record<string, FieldSketch>;
  arrayProfile: { minLength: number | null; maxLength: number | null; elementTypes: string[] } | null;
}

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

async function readCaseRows(file: string): Promise<Array<Record<string, unknown>>> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // malformed rows contribute nothing to the schema
    }
  }
  return rows;
}

function kindOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  switch (typeof v) {
    case 'boolean':
      return 'boolean';
    case 'number':
      return 'number';
    case 'string':
      return 'string';
    case 'object':
      return 'object';
    default:
      return 'other';
  }
}

function observeField(acc: FieldAcc, value: unknown): void {
  acc.present++;
  acc.types.add(kindOf(value));
  const k = kindOf(value);
  if (acc.samples.length < 3 && (k === 'string' || k === 'number' || k === 'boolean' || k === 'null')) {
    acc.samples.push(typeof value === 'string' ? value.slice(0, 24) : value);
  }
}

/** Observe one encoded input (depth ≤ 2 for nested key sketches). */
function observeInput(input: unknown, acc: UnitAcc): void {
  acc.roots.add(kindOf(input));
  if (Array.isArray(input)) {
    acc.arrMin = acc.arrMin === null ? input.length : Math.min(acc.arrMin, input.length);
    acc.arrMax = acc.arrMax === null ? input.length : Math.max(acc.arrMax, input.length);
    for (let i = 0; i < Math.min(input.length, 16); i++) acc.elemTypes.add(kindOf(input[i]));
  }
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    for (const key of Object.keys(obj).slice(0, 32)) {
      const field = acc.fields.get(key) ?? { present: 0, types: new Set<string>(), samples: [] };
      observeField(field, obj[key]);
      acc.fields.set(key, field);
      const v = obj[key];
      if (v && typeof v === 'object' && !Array.isArray(v) && acc.nested.size < 64) {
        const inner = v as Record<string, unknown>;
        for (const sub of Object.keys(inner).slice(0, 8)) {
          const nestedKey = `${key}.${sub}`;
          const nested = acc.nested.get(nestedKey) ?? { present: 0, types: new Set<string>(), samples: [] };
          observeField(nested, inner[sub]);
          acc.nested.set(nestedKey, nested);
        }
      }
    }
  }
}

function toSketch(acc: UnitAcc): UnitSketch {
  const cases = acc.cases;
  const fields: Record<string, FieldSketch> = {};
  for (const [key, f] of [...acc.fields.entries()].slice(0, 64)) {
    fields[key] = { presence: f.present, optional: f.present < cases, types: [...f.types], samples: f.samples };
  }
  const nested: Record<string, FieldSketch> = {};
  for (const [key, f] of [...acc.nested.entries()].slice(0, 64)) {
    nested[key] = { presence: f.present, optional: f.present < cases, types: [...f.types], samples: f.samples };
  }
  return {
    cases,
    rootTypes: [...acc.roots],
    fields,
    nested,
    arrayProfile:
      acc.arrMin === null && acc.arrMax === null
        ? null
        : { minLength: acc.arrMin, maxLength: acc.arrMax, elementTypes: [...acc.elemTypes] },
  };
}

const m: Module = {
  id: 'record-schema-infer',
  name: 'Schema Inference',
  category: 'record',
  description: 'Builds a per-unit union JSON-schema sketch of recorded encoded inputs (typeof per field, key presence, samples) after each recording run into .ta/schema.json.',
  keywords: ['schema', 'inference', 'types', 'union', 'coverage'],
  features: [
    { id: 'record-schema-infer:per-unit-schema', name: 'Per-unit schema', description: 'Groups encoded inputs by unit and sketches each unit\'s root type union, top-level key set and array length profile from the full recorded history.', kind: 'hook' },
    { id: 'record-schema-infer:union-types', name: 'Union types', description: 'Every field accumulates the set of observed JSON kinds (null/boolean/number/string/array/object), producing honest unions instead of single guessed types.', kind: 'analyzer' },
    { id: 'record-schema-infer:optional-keys', name: 'Optional keys', description: 'A key is marked optional when its presence count is below the unit\'s case count — direct evidence for TS optional properties during porting.', kind: 'analyzer' },
    { id: 'record-schema-infer:sample-values', name: 'Sample values', description: 'Keeps up to three observed primitive samples per field (strings trimmed to 24 chars) so the sketch doubles as a fixture catalog.', kind: 'report' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    ctx.on('record:after', async () => {
      try {
        const rows = await readCaseRows(artifactFile(config, 'cases.jsonl'));
        const accs = new Map<string, UnitAcc>();
        for (const row of rows) {
          const unit = typeof row['unit'] === 'string' ? row['unit'] : '';
          if (!unit) continue;
          const acc =
            accs.get(unit) ??
            ({
              cases: 0,
              roots: new Set<string>(),
              fields: new Map<string, FieldAcc>(),
              nested: new Map<string, FieldAcc>(),
              arrMin: null,
              arrMax: null,
              elemTypes: new Set<string>(),
            } satisfies UnitAcc);
          acc.cases++;
          observeInput(row['input'], acc);
          accs.set(unit, acc);
        }
        const units: Record<string, UnitSketch> = {};
        let listed = 0;
        for (const [unit, acc] of [...accs.entries()].sort((a, b) => b[1].cases - a[1].cases)) {
          if (listed >= 128) break;
          units[unit] = toSketch(acc);
          listed++;
        }
        const report = {
          generatedAt: new Date().toISOString(),
          cases: rows.length,
          units,
          note: 'Sketches describe the ENCODED wire form stored in cases.jsonl (codec-wrapped values appear as objects with $codec/v).',
        };
        const file = artifactFile(config, 'schema.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        ctx.log.info(`schema-infer: ${listed} units sketched from ${rows.length} cases -> ${path.basename(file)}`);
      } catch (err) {
        ctx.log.warn(`record-schema-infer failed: ${String(err)}`);
      }
    });
  },
};

export default m;
