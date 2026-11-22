import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-tool-schemas — draft-lite JSON Schema validation for MCP tool inputs:
 * validateToolInput() checks type/properties/items/required/enum/const/
 * additionalProperties recursively (errors carry $-paths) and can softly
 * coerce "42"/"true" strings into the declared number/integer/boolean before
 * validating, so lenient clients still pass. `ta schema-check` drives a table
 * of expected-pass / expected-fail cases and shows the -32602 JSON-RPC error
 * frame a server would answer with for invalid arguments.
 */

type SchemaLite = {
  type?: 'object' | 'array' | 'string' | 'number' | 'integer' | 'boolean';
  properties?: Record<string, SchemaLite>;
  required?: readonly string[];
  items?: SchemaLite;
  enum?: readonly unknown[];
  const?: unknown;
  additionalProperties?: boolean;
};

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

function typeMatches(type: SchemaLite['type'], value: unknown): boolean {
  switch (type) {
    case 'object': return isObj(value);
    case 'array': return Array.isArray(value);
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    default: return true;
  }
}

/** soft coercion: a JSON string whose text parses as the declared primitive becomes that primitive. */
function coerceScalar(type: SchemaLite['type'], value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const t = value.trim();
  if (type === 'number' && /^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  if (type === 'integer' && /^-?\d+$/.test(t)) return Number(t);
  if (type === 'boolean' && (t === 'true' || t === 'false')) return t === 'true';
  return value;
}

interface Validated { ok: boolean; errors: string[]; value: unknown }

function validate(schema: SchemaLite, value: unknown, path: string, coerce: boolean): Validated {
  const errors: string[] = [];
  let out = value;
  if ('const' in schema && value !== schema.const) errors.push(`${path} must equal const ${JSON.stringify(schema.const)}`);
  if (schema.enum !== undefined && !schema.enum.includes(value)) errors.push(`${path} must be one of ${JSON.stringify(schema.enum)}`);
  if (schema.type !== undefined) {
    if (coerce) out = coerceScalar(schema.type, out);
    if (!typeMatches(schema.type, out)) {
      errors.push(`${path} expected ${schema.type}, got ${Array.isArray(out) ? 'array' : typeof out}`);
      return { ok: errors.length === 0, errors, value: out };
    }
  }
  if (schema.type === 'object' && isObj(out)) {
    const props = schema.properties ?? {};
    const built: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(props)) {
      if (Object.prototype.hasOwnProperty.call(out, key)) {
        const r = validate(child, out[key], `${path}.${key}`, coerce);
        errors.push(...r.errors);
        built[key] = r.value;
      } else if (schema.required?.includes(key)) {
        errors.push(`${path}.${key} is required`);
      }
    }
    for (const key of Object.keys(out)) {
      if (!(key in props)) {
        if (schema.additionalProperties === false) errors.push(`${path}.${key}: additional property not allowed`);
        built[key] = out[key];
      }
    }
    out = built;
  }
  if (schema.type === 'array' && Array.isArray(out) && schema.items !== undefined) {
    const items: unknown[] = [];
    out.forEach((el, i) => {
      const r = validate(schema.items as SchemaLite, el, `${path}[${i}]`, coerce);
      errors.push(...r.errors);
      items.push(r.value);
    });
    out = items;
  }
  return { ok: errors.length === 0, errors, value: out };
}

/** Validate one MCP tool input against a schema; coerce=true applies soft scalar coercion first. */
function validateToolInput(schema: SchemaLite, input: unknown, coerce = false): Validated {
  return validate(schema, input, '$', coerce);
}

const ECHO_SCHEMA: SchemaLite = { type: 'object', properties: { message: { type: 'string' }, shout: { type: 'boolean' } }, required: ['message'] };
const ARTIFACT_SCHEMA: SchemaLite = { type: 'object', properties: { file: { enum: ['analysis.json', 'cases.jsonl', 'gate.json', 'diff.json'] } }, required: ['file'] };
const MODE_SCHEMA: SchemaLite = { type: 'object', properties: { mode: { const: 'strict' }, level: { type: 'integer' } }, required: ['mode', 'level'], additionalProperties: false };

interface CaseRow { label: string; schema: SchemaLite; input: unknown; coerce: boolean; expectOk: boolean }

const CASES: readonly CaseRow[] = [
  { label: 'echo valid', schema: ECHO_SCHEMA, input: { message: 'hi', shout: false }, coerce: false, expectOk: true },
  { label: 'echo missing required message', schema: ECHO_SCHEMA, input: { shout: true }, coerce: false, expectOk: false },
  { label: 'echo message wrong type', schema: ECHO_SCHEMA, input: { message: 7 }, coerce: false, expectOk: false },
  { label: 'artifact enum member', schema: ARTIFACT_SCHEMA, input: { file: 'gate.json' }, coerce: false, expectOk: true },
  { label: 'artifact enum non-member', schema: ARTIFACT_SCHEMA, input: { file: 'nope.json' }, coerce: false, expectOk: false },
  { label: 'mode const match', schema: MODE_SCHEMA, input: { mode: 'strict', level: 2 }, coerce: false, expectOk: true },
  { label: 'mode const mismatch', schema: MODE_SCHEMA, input: { mode: 'loose', level: 2 }, coerce: false, expectOk: false },
  { label: 'mode level string uncoerced', schema: MODE_SCHEMA, input: { mode: 'strict', level: '2' }, coerce: false, expectOk: false },
  { label: 'mode level string coerced', schema: MODE_SCHEMA, input: { mode: 'strict', level: '2' }, coerce: true, expectOk: true },
  { label: 'mode extra key rejected', schema: MODE_SCHEMA, input: { mode: 'strict', level: 1, extra: true }, coerce: false, expectOk: false },
];

const schemaCheckCommand: CommandSpec = {
  name: 'schema-check',
  summary: 'Self-test the draft-lite tool input validator: pass/fail cases for types, required sets, const/enum, additionalProperties, and soft coercion.',
  usage: 'ta schema-check [--json]',
  description: 'Runs ten labeled validation cases across three tool schemas and asserts each outcome matches expectation; the first failing case is also rendered as the JSON-RPC -32602 error frame a server would return for invalid tool arguments.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const rows: Record<string, unknown>[] = [];
    const mismatches: string[] = [];
    for (const c of CASES) {
      const r = validateToolInput(c.schema, c.input, c.coerce);
      const asExpected = r.ok === c.expectOk;
      if (!asExpected) mismatches.push(`${c.label}: expected ${c.expectOk ? 'pass' : 'fail'}, got ${r.ok ? 'pass' : 'fail'}`);
      rows.push({ case: c.label, expect: c.expectOk ? 'pass' : 'fail', got: r.ok ? 'pass' : 'fail', coerce: c.coerce, errors: r.errors.slice(0, 2).join('; ') || '—' });
    }
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({ cases: rows, mismatches }, null, 2) + '\n');
      return mismatches.length ? 1 : 0;
    }
    ctx.log.table(rows);
    const failed = CASES.map((c) => ({ c, r: validateToolInput(c.schema, c.input, c.coerce) })).find((x) => !x.r.ok);
    if (failed) {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0', id: 42, error: { code: -32602, message: 'invalid tool arguments', data: { errors: failed.r.errors } },
      }, null, 2) + '\n');
    }
    ctx.log.info(`schema-check: ${rows.length} cases — ${mismatches.length} outcome mismatches; the frame above is the -32602 response invalid arguments would produce`);
    if (mismatches.length) { for (const mm of mismatches) ctx.log.error(mm); return 1; }
    ctx.log.info('schema-check passed — types, required sets, const/enum, additionalProperties, and coercion all behave as declared');
    return 0;
  },
};

const m: Module = {
  id: 'mcp-tool-schemas',
  name: 'Tool JSON Schemas',
  category: 'mcp',
  description: 'Draft-lite JSON Schema validation for MCP tool inputs (ta schema-check): recursive type/properties/items checks, required sets, const/enum, additionalProperties rejection, and soft string-to-primitive coercion — with the -32602 error frame invalid arguments produce.',
  keywords: ['mcp', 'json-schema', 'validation', 'coercion', 'tools'],
  features: [
    { id: 'mcp-tool-schemas:draft-lite-validate', name: 'Draft-lite validator', description: 'validateToolInput() recurses through type/properties/items with $-path error strings, e.g. "$.arguments.level expected integer, got string".', kind: 'utility' },
    { id: 'mcp-tool-schemas:const-enum', name: 'const/enum checks', description: 'const enforces exact scalar equality and enum enforces membership; both produce distinct error messages listing the allowed values.', kind: 'utility' },
    { id: 'mcp-tool-schemas:required-sets', name: 'Required sets', description: 'required keys are enforced per-object with one $-path error per missing key, and additionalProperties:false rejects unknown keys.', kind: 'utility' },
    { id: 'mcp-tool-schemas:soft-coercion', name: 'Soft coercion', description: 'With coerce=true, "42"→42 (integer/number) and "true"/"false"→boolean are applied before validation and the validated output carries the coerced value.', kind: 'utility' },
    { id: 'mcp-tool-schemas:rpc-error-shape', name: 'RPC error shape', description: 'schema-check renders a failing case as the JSON-RPC 2.0 -32602 error frame (data.errors) a server answers invalid tools/call arguments with.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(schemaCheckCommand);
  },
};

export default m;
