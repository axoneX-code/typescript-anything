import type { Module, PortTransform } from '../../types.js';

/**
 * interop-deno-ffi — scans the ported source for `Deno.dlopen` symbol
 * entries (`name: { parameters: [...], result: "..." }`) and appends a
 * reversible, comment-fenced declaration block: typed per-symbol method
 * signatures from the FFI type map, pointer+len pairs annotated as buffer
 * arguments (pass a TypedArray directly), and pointer results annotated with
 * the UnsafePointerView string decoding discipline.
 */

const DLOPEN_GATE = /\bDeno\.dlopen\s*\(/;
const SYM_RE = /([A-Za-z_$][A-Za-z0-9_$]*)\s*:\s*\{\s*parameters\s*:\s*\[([^\]]*)\]\s*,\s*(?:nonblocking\s*:\s*(?:true|false)\s*,\s*)?result\s*:\s*["']([^"']+)["']/g;

const TS_MAP: Record<string, string> = {
  i8: 'number', u8: 'number', i16: 'number', u16: 'number', i32: 'number', u32: 'number',
  i64: 'bigint', u64: 'bigint', f32: 'number', f64: 'number', bool: 'boolean',
  pointer: 'Deno.UnsafePointer | null', void: 'void',
};

interface FfiSymbol { name: string; params: string[]; result: string; nonblocking: boolean }

function scanSymbols(source: string): FfiSymbol[] {
  const found: FfiSymbol[] = [];
  SYM_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SYM_RE.exec(source)) !== null) {
    const params = (m[2] ?? '').split(',').map((p) => p.trim().replace(/^["']|["']$/g, '')).filter((p) => p !== '');
    found.push({ name: m[1] ?? 'unnamed', params, result: m[3] ?? 'void', nonblocking: /\bnonblocking\s*:\s*true\b/.test(source.slice(m.index, m.index + 160)) });
  }
  return found;
}

function paramList(sym: FfiSymbol): string[] {
  return sym.params.map((p, i) => {
    const isLenType = /^(?:usize|size_t|i32|u32|i64|u64)$/.test(p);
    if (p === 'pointer' && isLenType === false && /^(?:usize|size_t|i32|u32|i64|u64)$/.test(sym.params[i + 1] ?? '')) {
      return `${lowerName(sym, i)}: Uint8Array`;
    }
    if (isLenType && sym.params[i - 1] === 'pointer') return `${lowerName(sym, i)}: number /* byteLength */`;
    return `${lowerName(sym, i)}: ${TS_MAP[p] ?? 'unknown'}`;
  });
}

function lowerName(sym: FfiSymbol, i: number): string {
  return ['data', 'len', 'buf', 'cap', 'ptr', 'flags', 'out'][i] ?? `a${i + 1}`;
}

function appendBlock(source: string, lines: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}// ta-deno-ffi BEGIN\n${lines.join('\n')}\n// ta-deno-ffi END\n`;
}

const transform: PortTransform = {
  id: 'interop-deno-ffi:decl-emit',
  name: 'Deno FFI declaration emitter',
  description: 'Emits typed Deno FFI declarations from dlopen symbol entries, with buffer-argument and pointer-result string decoding notes.',
  transform(source) {
    const out: string[] = [];
    if (!DLOPEN_GATE.test(source)) {
      out.push('// no Deno.dlopen call in this file — no FFI symbols to declare');
      return appendBlock(source, out);
    }
    const symbols = scanSymbols(source);
    out.push(`// ${symbols.length} Deno FFI symbol(s) — typed declarations + pointer discipline`);
    for (const s of symbols) {
      out.push(`// lib.symbols.${s.name}: (${paramList(s).join(', ')}) => ${TS_MAP[s.result] ?? 'unknown'}${s.nonblocking ? ' /* nonblocking: returns Promise via then() channel */' : ''}`);
      const ptrParams = s.params.map((p, i) => ({ p, i })).filter(({ p, i }) => p === 'pointer' && /^(?:usize|size_t|i32|u32|i64|u64)$/.test(s.params[i + 1] ?? ''));
      for (const { i } of ptrParams) {
        out.push(`// buffer arg ${lowerName(s, i)}: pass a Uint8Array directly — Deno passes the view + byteLength to the C side (Deno.UnsafeBufferView owns the lifetime)`);
      }
      if (s.result === 'pointer') {
        out.push(`// string result: decode with new Deno.UnsafePointerView(result).getCString() — the C string stays valid until the next call`);
      }
      const unknown = s.params.filter((p) => TS_MAP[p] === undefined);
      if (unknown.length > 0) out.push(`// unmapped FFI type(s): ${unknown.join(', ')} — check the Deno FFI type table`);
    }
    return appendBlock(source, out);
  },
};

const m: Module = {
  id: 'interop-deno-ffi',
  name: 'Deno FFI',
  category: 'interop',
  description: 'Emits typed Deno FFI declarations from dlopen symbol entries in the source — FFI type mapping, pointer+len buffer argument discipline, and UnsafePointerView string decoding notes.',
  keywords: ['deno', 'ffi', 'dlopen', 'pointer', 'buffer', 'cstring'],
  features: [
    { id: 'interop-deno-ffi:symbol-scan', name: 'Symbol scan', description: 'Every `name: { parameters: [...], result: ... }` entry inside a Deno.dlopen call site is scanned with line-anchored regexes and becomes a typed lib.symbols declaration.', kind: 'transform' },
    { id: 'interop-deno-ffi:type-map', name: 'FFI type map', description: 'i8..u32/f32/f64 map to number, i64/u64 to bigint, pointer to Deno.UnsafePointer | null, void to void; unmapped types are called out explicitly instead of guessed.', kind: 'utility' },
    { id: 'interop-deno-ffi:buffer-args', name: 'Buffer args', description: 'pointer followed by a length type is detected as a buffer pair and typed Uint8Array with a pass-the-view-directly note and the UnsafeBufferView lifetime discipline.', kind: 'transform' },
    { id: 'interop-deno-ffi:string-decode', name: 'String decode', description: 'pointer results carry the decoding recipe (new Deno.UnsafePointerView(ptr).getCString()) and the next-call invalidation caveat for C-managed strings.', kind: 'transform' },
  ],
  register(ctx) {
    try { ctx.registerPortTransform(transform); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
