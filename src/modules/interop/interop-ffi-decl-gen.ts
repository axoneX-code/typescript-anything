import type { Module, PortTransform } from '../../types.js';

/**
 * interop-ffi-decl-gen — scans `// ffi: <name>(<ctypes>) -> <ctype>` hints
 * in the ported source and appends a reversible, comment-fenced block of
 * extern-style declarations: C-mangled symbol names with stdcall-ish
 * byte-size decoration, snake/camel aliases in both directions,
 * arity-checked signatures, and a sync + async (Promise) pair per symbol.
 */

interface FfiDecl {
  name: string;
  args: string[];
  ret: string;
  async: boolean;
  line: number;
}

const FFI_LINE = /^\s*\/\/\s*ffi:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([^)]*)\)\s*->\s*([A-Za-z_$][A-Za-z0-9_$*]*)\s*(\[.*\])?\s*$/;

const TS_MAP: Record<string, string> = {
  i8: 'number', u8: 'number', i16: 'number', u16: 'number', i32: 'number', u32: 'number',
  i64: 'bigint', u64: 'bigint', f32: 'number', f64: 'number', bool: 'boolean',
  '*u8': 'Uint8Array', '*char': 'string', cstr: 'string', void: 'void',
};
const BYTES: Record<string, number> = {
  i8: 1, u8: 1, bool: 1, i16: 2, u16: 2, i32: 4, u32: 4, f32: 4,
  i64: 8, u64: 8, f64: 8, '*u8': 8, '*char': 8, cstr: 8, void: 0,
};

function tsOf(ct: string): string {
  return TS_MAP[ct] ?? 'unknown';
}

function mangle(name: string, args: string[]): string {
  const bytes = args.reduce((sum, a) => sum + (BYTES[a] ?? 0), 0);
  return `${name}@${bytes}`;
}

function camel(name: string): string {
  return name.includes('_') ? name.replace(/_([a-z0-9])/g, (_m: string, c: string) => c.toUpperCase()) : name;
}
function snake(name: string): string {
  return /[A-Z]/.test(name) ? name.replace(/([a-z0-9])([A-Z])/g, (_m: string, a: string, b: string) => `${a}_${b}`).toLowerCase() : name;
}

function paramNames(n: number): string[] {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: n }, (_v, i) => alphabet[i] ?? `a${i}`);
}

function appendBlock(source: string, lines: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}// ta-ffi-decl BEGIN\n${lines.join('\n')}\n// ta-ffi-decl END\n`;
}

const transform: PortTransform = {
  id: 'interop-ffi-decl-gen:extern-emit',
  name: 'FFI extern declaration emitter',
  description: 'Turns `// ffi:` hints into extern-style declarations with mangled symbols, aliases, arity checks, and sync + async variants.',
  transform(source) {
    const decls: FfiDecl[] = [];
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = FFI_LINE.exec(lines[i] ?? '');
      if (!m) continue;
      const flags = (m[4] ?? '').replace(/[[\]]/g, '').split(',').map((f) => f.trim()).filter((f) => f !== '');
      decls.push({
        name: m[1] ?? 'unnamed',
        args: (m[2] ?? '').split(',').map((a) => a.trim()).filter((a) => a !== ''),
        ret: m[3] ?? 'void',
        async: flags.includes('async'),
        line: i + 1,
      });
    }
    const out: string[] = [`// extern declarations for ${decls.length} ffi symbol(s), scanned ${lines.length} line(s)`];
    for (const d of decls) {
      const ps = paramNames(d.args.length).map((p, i) => `${p}: ${tsOf(d.args[i] ?? 'void')}`);
      const retTs = tsOf(d.ret);
      const cName = snake(d.name);
      const jsName = camel(cName);
      out.push(`// declare const ${d.name}: (${ps.join(', ')}) => ${retTs}; // arity ${d.args.length}, mangled: ${mangle(cName, d.args)} (bind via __ta_${cName})`);
      out.push(`// ffi-alias: ${jsName} <-> ${cName} (snake <-> camel, source line ${d.line})`);
      if (d.async) {
        out.push(`// declare const ${d.name}Async: (${ps.join(', ')}) => Promise<${retTs}>; // napi-async wrapper: submits to the thread pool, resolves on the loop thread`);
      }
    }
    if (decls.length === 0) out.push('// no `// ffi:` hint lines found — no extern declarations to emit');
    return appendBlock(source, out);
  },
};

const m: Module = {
  id: 'interop-ffi-decl-gen',
  name: 'FFI Decl Gen',
  category: 'interop',
  description: 'Emits extern-style FFI declarations from `// ffi:` hints in the source — mangled symbol names with byte-size decoration, snake/camel aliases, arity annotations, and sync plus async Promise variants.',
  keywords: ['ffi', 'extern', 'mangle', 'alias', 'arity', 'sync'],
  features: [
    { id: 'interop-ffi-decl-gen:mangle', name: 'Symbol mangling', description: 'C names are decorated stdcall-style with the summed argument byte sizes (i32→4, f64→8, pointer→8 …) and prefixed `__ta_` as the binding key.', kind: 'utility' },
    { id: 'interop-ffi-decl-gen:alias', name: 'Bidirectional aliases', description: 'Every declaration records the snake_case <-> camelCase alias pair in both directions with the source line it came from.', kind: 'transform' },
    { id: 'interop-ffi-decl-gen:arity', name: 'Arity-checked signatures', description: 'Parameter lists are generated with typed, alphabetized parameter names and annotated `arity N` so call-sites can be arity-checked against the extern.', kind: 'transform' },
    { id: 'interop-ffi-decl-gen:sync-variants', name: 'Sync + async variants', description: 'The [async] flag additionally declares `<name>Async: (...) => Promise<Ret>` documenting the napi thread-pool to loop-thread handoff.', kind: 'generator' },
  ],
  register(ctx) {
    try { ctx.registerPortTransform(transform); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
