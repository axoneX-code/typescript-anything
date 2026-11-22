import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-struct-layout — gate check that computes packed-struct layouts
 * from `// ta-struct[: packed]: Name { x: f64; tag: u8 @8 }` comments using
 * real alignment rules (natural alignment per C type, tail padding to the
 * struct alignment; packed = align 1), verifies any `@N` asserted offsets,
 * audits DataView calls for explicit endianness, and writes the computed
 * layout tables to the artifacts dir.
 */

const BYTES: Record<string, number> = {
  i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, f16: 2, i32: 4, u32: 4, f32: 4,
  i64: 8, u64: 8, f64: 8, ptr: 8, usize: 8, i128: 16, u128: 16, f128: 16,
};

interface FieldSpec { name: string; type: string; at: number | null }
interface FieldLayout { name: string; type: string; offset: number; size: number; at: number | null }
interface StructLayout { name: string; packed: boolean; align: number; size: number; fields: FieldLayout[] }

const STRUCT_RE = /^\s*\/\/\s*ta-struct\s*(packed)?\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\{(.*)\}\s*$/;

function alignUp(value: number, align: number): number {
  return align <= 1 ? value : Math.ceil(value / align) * align;
}

function parseStruct(line: string): { name: string; packed: boolean; fields: FieldSpec[] } | null {
  const m = STRUCT_RE.exec(line);
  if (!m) return null;
  const fields: FieldSpec[] = [];
  for (const raw of (m[3] ?? '').split(/[;,]/)) {
    const chunk = raw.trim();
    if (chunk === '') continue;
    const f = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:@\s*(\d+))?$/.exec(chunk);
    if (!f) continue;
    fields.push({ name: f[1] ?? 'field', type: f[2] ?? 'u8', at: f[3] !== undefined ? Number(f[3]) : null });
  }
  return { name: m[2] ?? 'Struct', packed: (m[1] ?? '') === 'packed', fields };
}

function layoutStruct(name: string, packed: boolean, fields: FieldSpec[]): StructLayout {
  let end = 0;
  let maxAlign = 1;
  const out: FieldLayout[] = [];
  for (const f of fields) {
    const size = BYTES[f.type] ?? 8;
    const align = packed ? 1 : size;
    maxAlign = Math.max(maxAlign, align);
    const offset = alignUp(end, align);
    out.push({ name: f.name, type: f.type, offset, size, at: f.at });
    end = offset + size;
  }
  return { name, packed, align: packed ? 1 : maxAlign, size: alignUp(end, packed ? 1 : maxAlign), fields: out };
}

const m: Module = {
  id: 'interop-struct-layout',
  name: 'Struct Layout',
  category: 'interop',
  description: 'Computes packed-struct layouts from ta-struct comments with real alignment rules (natural alignment, tail padding), verifies asserted field offsets, audits DataView endianness explicitness, and records layout tables as an artifact.',
  keywords: ['struct', 'layout', 'alignment', 'offset', 'endian', 'packed'],
  features: [
    { id: 'interop-struct-layout:align-rules', name: 'Alignment rules', description: 'Natural alignment per C type (i8→1, f16→2, i32/f32→4, i64/f64/ptr→8, f128→16) with packed structs collapsing to align 1.', kind: 'check' },
    { id: 'interop-struct-layout:size-calc', name: 'Size calc', description: 'Struct size is the aligned end of the last field plus tail padding to the struct alignment (skipped entirely when packed).', kind: 'check' },
    { id: 'interop-struct-layout:offset-verify', name: 'Offset verify', description: 'Field assertions `name @N` are compared against the computed offset; any mismatch is a layout failure with expected vs asserted values.', kind: 'check' },
    { id: 'interop-struct-layout:endian-explicit', name: 'Endian explicit', description: 'DataView get/set calls for 16/32/64-bit accessors must pass an explicit littleEndian boolean; implicit platform endianness is flagged.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-struct-layout:layout',
      name: 'Struct layout discipline',
      severity: 'error',
      description: 'Computes declared struct layouts, verifies asserted offsets, and audits endianness explicitness.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-struct-layout:layout';
        try {
          const details: string[] = [];
          const layouts: StructLayout[] = [];
          let offsetFails = 0;
          let endianWarns = 0;
          const files = gctx.listFiles('.', (rel) => /\.(?:[cm]?[jt]s)$/.test(rel));
          for (const rel of files.slice(0, 300)) {
            const text = gctx.readFileText(rel);
            if (text === null) continue;
            const fileLines = text.split('\n');
            fileLines.forEach((line, i) => {
              const parsed = parseStruct(line);
              if (parsed) {
                const layout = layoutStruct(parsed.name, parsed.packed, parsed.fields);
                layouts.push(layout);
                details.push(`${rel}:${i + 1}: struct ${layout.name} ${layout.packed ? '(packed) ' : ''}size=${layout.size} align=${layout.align} — ${layout.fields.map((f) => `${f.name}@${f.offset}`).join(', ')}`);
                for (const f of layout.fields) {
                  if (f.at !== null && f.at !== f.offset) {
                    offsetFails++;
                    details.push(`${rel}:${i + 1}: ${layout.name}.${f.name} asserted offset ${f.at} != computed ${f.offset} — alignment drift`);
                  }
                }
              }
              const dv = /\.(?:get|set)(?:Uint|Int|Float|Big)(?:16|32|64)\w*\s*\(([^()]*)\)/.exec(line);
              if (dv) {
                const args = (dv[1] ?? '').split(',');
                const endianArg = (args[1] ?? '').trim();
                if (endianArg !== 'true' && endianArg !== 'false') {
                  endianWarns++;
                  if (details.length < 40) details.push(`${rel}:${i + 1}: DataView ${line.trim().slice(0, 60)}… — implicit platform endianness; pass explicit true/false`);
                }
              }
            });
          }
          try {
            const artFile = path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'struct-layout.json');
            mkdirSync(path.dirname(artFile), { recursive: true });
            writeFileSync(artFile, `${JSON.stringify({ generatedAt: new Date().toISOString(), structs: layouts }, null, 2)}\n`, 'utf8');
            details.push(`layout table for ${layouts.length} struct(s) written to struct-layout.json`);
          } catch (writeErr) {
            details.push(`cannot write struct-layout.json: ${writeErr instanceof Error ? writeErr.message : String(writeErr)}`);
          }
          if (offsetFails > 0) {
            return { check: id, status: 'fail', severity: 'error', summary: `${offsetFails} asserted offset mismatch(es) across ${layouts.length} computed struct layout(s)`, details: details.slice(0, 40) };
          }
          if (endianWarns > 0) {
            return { check: id, status: 'warn', severity: 'error', summary: `${layouts.length} layout(s) computed cleanly but ${endianWarns} DataView call(s) rely on implicit platform endianness`, details: details.slice(0, 40) };
          }
          if (layouts.length === 0) {
            return { check: id, status: 'skip', severity: 'error', summary: 'no ta-struct declarations found — layout check skipped', details };
          }
          return { check: id, status: 'pass', severity: 'error', summary: `${layouts.length} struct layout(s) computed and every asserted offset matches`, details: details.slice(0, 40) };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
