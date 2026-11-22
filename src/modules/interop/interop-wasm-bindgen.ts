import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * interop-wasm-bindgen — `ta bindgen --file <mod.wasm>` decodes the
 * wasm-bindgen ABI surface: LEB128 walk of type/import/function/export
 * sections, `__wbindgen_*` glue classification, describe-static opcode
 * decoding (when the module instantiates), snake/camel glue-name mapping,
 * and a regenerated typed JS glue shim. `--dry` skips instantiation.
 */

interface Reader { buf: Uint8Array; pos: number }
interface BindgenProbe {
  imports: { module: string; field: string; kind: number; typeIdx: number }[];
  exports: { name: string; kind: number; index: number }[];
  arities: number[]; importFuncTypes: number[]; moduleFuncTypes: number[];
}

/** Module-scoped ambient shape for the WebAssembly global (lib ES2022 has no DOM typings). */
declare const WebAssembly: {
  readonly Memory: new (descriptor: { initial: number }) => { readonly buffer: ArrayBuffer };
  readonly Table: new (descriptor: { initial: number; element: 'anyfunc' }) => object;
  readonly Global: new (descriptor: { value: string; mutable: boolean }, value: number) => object;
  instantiate(bytes: Uint8Array, imports: Record<string, Record<string, unknown>>): Promise<{ instance: { exports: Record<string, unknown> } }>;
};

/** Documented subset of wasm-bindgen describe opcodes; unmapped codes are reported raw. */
const DESCRIBE_OPS: Record<number, string> = {
  0x01: 'nullable', 0x02: 'u8', 0x03: 'u16', 0x04: 'u32', 0x05: 'i8', 0x06: 'i16',
  0x07: 'i32', 0x08: 'i64', 0x09: 'f32', 0x0a: 'f64', 0x0b: 'bool', 0x0c: 'char', 0x0d: 'string', 0x0e: 'externref',
};

function u8(r: Reader): number { const b = r.buf[r.pos]; r.pos += 1; return b; }

function uleb(r: Reader): number {
  let value = 0;
  let shift = 0;
  for (;;) {
    const b = u8(r);
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return value;
    shift += 7;
    if (shift > 35) return value;
  }
}

function wname(r: Reader): string {
  const len = uleb(r);
  const bytes = r.buf.subarray(r.pos, r.pos + len);
  r.pos += len;
  return new TextDecoder().decode(bytes);
}

function stubFor(kind: number): unknown {
  if (kind === 0) return () => 0;
  if (kind === 1) return new WebAssembly.Table({ initial: 1, element: 'anyfunc' });
  if (kind === 2) return new WebAssembly.Memory({ initial: 1 });
  return new WebAssembly.Global({ value: 'i32', mutable: true }, 0);
}

function snakeToCamel(s: string): string {
  return s.replace(/_([a-z0-9])/g, (_m: string, c: string) => c.toUpperCase());
}

function camelToSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, (_m: string, a: string, b: string) => `${a}_${b}`).toLowerCase();
}

function parse(bytes: Uint8Array): BindgenProbe | null {
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) return null;
  const r: Reader = { buf: bytes, pos: 8 };
  const out: BindgenProbe = { imports: [], exports: [], arities: [], importFuncTypes: [], moduleFuncTypes: [] };
  while (r.pos < bytes.length) {
    const id = u8(r);
    const size = uleb(r);
    const bodyStart = r.pos;
    if (id === 1) {
      for (let i = 0, n = uleb(r); i < n; i++) {
        u8(r); // functype form 0x60
        const params = uleb(r);
        r.pos += params; // param valtypes are single bytes
        r.pos += uleb(r); // result valtypes
        out.arities.push(params);
      }
    } else if (id === 2) {
      for (let i = 0, n = uleb(r); i < n; i++) {
        const mod = wname(r), field = wname(r), kind = u8(r);
        const typeIdx = kind === 0 ? uleb(r) : 0;
        if (kind === 0) out.importFuncTypes.push(typeIdx);
        else { const flags = u8(r); uleb(r); if (flags & 1) uleb(r); }
        out.imports.push({ module: mod, field, kind, typeIdx });
      }
    } else if (id === 3) {
      for (let i = 0, n = uleb(r); i < n; i++) out.moduleFuncTypes.push(uleb(r));
    } else if (id === 7) {
      for (let i = 0, n = uleb(r); i < n; i++) out.exports.push({ name: wname(r), kind: u8(r), index: uleb(r) });
    }
    r.pos = bodyStart + size;
  }
  return out;
}

const bindgenCommand: CommandSpec = {
  name: 'bindgen',
  summary: 'Decode wasm-bindgen ABI descriptors and regenerate a JS glue shim.',
  usage: 'ta bindgen --file <module.wasm> [--dry]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) { ctx.log.error('bindgen requires --file <module.wasm> (or a positional path)'); return 2; }
    const abs = path.resolve(ctx.config.root, file);
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await fsp.readFile(abs)); } catch { ctx.log.error(`bindgen: cannot read ${file}`); return 2; }
    const info = parse(bytes);
    if (info === null) { ctx.log.error(`bindgen: ${file} is not a WebAssembly binary (bad magic)`); return 2; }
    const arityOf = (e: { kind: number; index: number }): number | null => {
      if (e.kind !== 0) return null;
      const t = e.index < info.importFuncTypes.length ? info.importFuncTypes[e.index] : info.moduleFuncTypes[e.index - info.importFuncTypes.length];
      return t === undefined ? null : info.arities[t] ?? null;
    };
    const describeSlots: { name: string; slot: number }[] = [];
    const glueInternals: string[] = [];
    const userExports: { name: string; arity: number | null }[] = [];
    for (const e of info.exports) {
      const dm = /^__wbindgen_describe_(\d+)$/.exec(e.name);
      if (dm) describeSlots.push({ name: e.name, slot: Number(dm[1]) });
      else if (e.name.startsWith('__wbindgen')) glueInternals.push(e.name);
      else userExports.push({ name: e.name, arity: arityOf(e) });
    }
    const descriptorMap: Record<string, string> = {};
    let instantiateError: string | null = null;
    if (args.flags.dry === undefined) {
      const importsObj: Record<string, Record<string, unknown>> = {};
      for (const imp of info.imports) (importsObj[imp.module] ?? (importsObj[imp.module] = {}))[imp.field] = stubFor(imp.kind);
      try {
        const { instance } = await WebAssembly.instantiate(bytes, importsObj);
        const ex = instance.exports as Record<string, unknown>;
        for (const d of describeSlots) {
          const fn = ex[d.name];
          if (typeof fn !== 'function') { descriptorMap[d.name] = 'static (not callable)'; continue; }
          try { const code = (fn as () => number)(); descriptorMap[d.name] = DESCRIBE_OPS[code] ?? `unknown-op-0x${code.toString(16)}`; }
          catch { descriptorMap[d.name] = 'call-failed'; }
        }
      } catch (err) { instantiateError = err instanceof Error ? err.message : String(err); }
    }
    for (const d of describeSlots) if (!(d.name in descriptorMap)) descriptorMap[d.name] = 'not-instantiated';

    const glueNames = userExports.map((u) => {
      const js = snakeToCamel(u.name);
      return { wasm: u.name, js, inverse: camelToSnake(js), roundTrip: camelToSnake(js) === u.name };
    });
    const paramList = (arity: number | null): string =>
      arity === null || arity > 8 ? '...args' : ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].slice(0, arity).join(', ');
    const shim = [
      `// generated by ta bindgen — regenerated JS glue for ${file}`,
      `// descriptor map: ${JSON.stringify(descriptorMap)}`,
      'export async function init(loadModule, imports) {',
      '  const { instance } = await WebAssembly.instantiate(await loadModule(), imports);',
      '  const wasm = instance.exports;',
      '  return {',
      ...userExports.map((u) => `    ${snakeToCamel(u.name)}: (${paramList(u.arity)}) => wasm.${u.name}(${paramList(u.arity)}),`),
      '  };',
      '}',
    ].join('\n');

    const artDir = ctx.config.artifactsDir;
    await fsp.mkdir(artDir, { recursive: true });
    const gluePath = path.join(artDir, 'bindgen-glue.js');
    await fsp.writeFile(gluePath, `${shim}\n`, 'utf8');
    const report = { generatedAt: new Date().toISOString(), file, imports: info.imports.map((i) => i.field), glueInternals,
      describeSlots: describeSlots.map((d) => d.slot), descriptorMap, glueNames, instantiateError, rebuilt: { file: gluePath, bytes: shim.length } };
    await fsp.writeFile(path.join(artDir, 'bindgen-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    ctx.log.table([{ file, exports: info.exports.length, glueInternals: glueInternals.length, describeSlots: describeSlots.length, userExports: userExports.length, instantiated: instantiateError === null }]);
    for (const g of glueNames) ctx.log.info(`bindgen: ${g.wasm} -> ${g.js}${g.roundTrip ? '' : ' (asymmetric)'}`);
    for (const [k, v] of Object.entries(descriptorMap)) ctx.log.info(`bindgen: descriptor ${k} = ${v}`);
    if (instantiateError !== null) ctx.log.warn(`bindgen: instantiation failed (${instantiateError}) — descriptors marked not-instantiated`);
    ctx.log.info(`bindgen: wrote bindgen-glue.js (${userExports.length} wrappers) and bindgen-report.json under ${artDir}`);
    return 0;
  },
};

const m: Module = {
  id: 'interop-wasm-bindgen',
  name: 'Bindgen Decoder',
  category: 'interop',
  description: 'Decodes wasm-bindgen ABI descriptors from a wasm binary — describe-static opcode map, snake/camel glue-name mapping, and a regenerated typed JS glue shim written to the artifacts dir.',
  keywords: ['wasm-bindgen', 'bindgen', 'abi', 'descriptor', 'glue', 'wasm'],
  features: [
    { id: 'interop-wasm-bindgen:parse', name: 'Binary parse', description: 'LEB128 walk of type/import/function/export sections extracting function arities and the full export table.', kind: 'command' },
    { id: 'interop-wasm-bindgen:descriptor-map', name: 'Descriptor map', description: '`__wbindgen_describe_<n>` statics are called on an instantiated module and decoded against a documented opcode subset; unknown codes are reported raw.', kind: 'command' },
    { id: 'interop-wasm-bindgen:glue-names', name: 'Glue names', description: 'Maps wasm snake_case exports to JS camelCase glue names and verifies the inverse mapping round-trips.', kind: 'utility' },
    { id: 'interop-wasm-bindgen:rebuild', name: 'Glue rebuild', description: 'Regenerates a typed JS glue shim (async init loader + per-export wrappers with arity-derived parameters) as bindgen-glue.js.', kind: 'generator' },
  ],
  register(ctx) {
    try { ctx.registerCommand(bindgenCommand); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
