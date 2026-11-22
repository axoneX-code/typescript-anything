import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * interop-wasm-loader — `ta wasm --file <mod.wasm>` walks the binary's
 * sections (type/import/export/memory) with a hand-rolled LEB128 reader,
 * generates a stub `imports` object for every wasm import, instantiates the
 * module with those stubs, and reports the live memory buffer plus export
 * kinds. `--dry` probes without instantiating.
 */

interface Reader { buf: Uint8Array; pos: number }
interface WasmImport { module: string; field: string; kind: number }
interface WasmExport { name: string; kind: number; index: number }
interface WasmMemory { minPages: number; maxPages: number | null }
interface WasmProbe { sections: { id: number; name: string; bytes: number }[]; imports: WasmImport[]; exports: WasmExport[]; memories: WasmMemory[] }

/** Module-scoped ambient shape for the WebAssembly global (lib ES2022 has no DOM typings). */
declare const WebAssembly: {
  readonly Memory: new (descriptor: { initial: number }) => { readonly buffer: ArrayBuffer };
  readonly Table: new (descriptor: { initial: number; element: 'anyfunc' }) => object;
  readonly Global: new (descriptor: { value: string; mutable: boolean }, value: number) => object;
  instantiate(bytes: Uint8Array, imports: Record<string, Record<string, unknown>>): Promise<{ instance: { exports: Record<string, unknown> } }>;
};

const SECTION_NAMES: Record<number, string> = {
  0: 'custom', 1: 'type', 2: 'import', 3: 'function', 4: 'table', 5: 'memory',
  6: 'global', 7: 'export', 8: 'start', 9: 'elem', 10: 'code', 11: 'data', 12: 'datacount',
};
const KIND_NAMES = ['func', 'table', 'memory', 'global'];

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

/** Skips the kind-specific payload of one import entry (kind byte already consumed). */
function skipImportPayload(r: Reader, kind: number): void {
  if (kind === 0) { uleb(r); return; }
  if (kind === 1 || kind === 2) { const flags = u8(r); uleb(r); if (flags & 1) uleb(r); return; }
  u8(r); u8(r); // global: valtype + mutability
}

function probe(bytes: Uint8Array): WasmProbe | null {
  if (bytes.length < 8 || bytes[0] !== 0x00 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) return null;
  const r: Reader = { buf: bytes, pos: 8 };
  const out: WasmProbe = { sections: [], imports: [], exports: [], memories: [] };
  while (r.pos < bytes.length) {
    const id = u8(r);
    const size = uleb(r);
    const bodyStart = r.pos;
    if (id === 2) {
      for (let i = 0, n = uleb(r); i < n; i++) {
        const mod = wname(r);
        const field = wname(r);
        const kind = u8(r);
        skipImportPayload(r, kind);
        out.imports.push({ module: mod, field, kind });
      }
    } else if (id === 5) {
      for (let i = 0, n = uleb(r); i < n; i++) {
        const flags = u8(r);
        out.memories.push({ minPages: uleb(r), maxPages: flags & 1 ? uleb(r) : null });
      }
    } else if (id === 7) {
      for (let i = 0, n = uleb(r); i < n; i++) {
        out.exports.push({ name: wname(r), kind: u8(r), index: uleb(r) });
      }
    }
    out.sections.push({ id, name: SECTION_NAMES[id] ?? `sect-${id}`, bytes: size });
    r.pos = bodyStart + size;
  }
  return out;
}

/** One stub per import kind — both the live value (for instantiation) and the source text (for the emitted module). */
function stub(imp: WasmImport): { text: string; value: unknown } {
  if (imp.kind === 0) return { text: `${imp.field}: () => 0 /* i32 stub */`, value: () => 0 };
  if (imp.kind === 1) return { text: `${imp.field}: new WebAssembly.Table({ initial: 1, element: 'anyfunc' })`, value: new WebAssembly.Table({ initial: 1, element: 'anyfunc' }) };
  if (imp.kind === 2) return { text: `${imp.field}: new WebAssembly.Memory({ initial: 1 })`, value: new WebAssembly.Memory({ initial: 1 }) };
  return { text: `${imp.field}: new WebAssembly.Global({ value: 'i32', mutable: true }, 0)`, value: new WebAssembly.Global({ value: 'i32', mutable: true }, 0) };
}

const wasmCommand: CommandSpec = {
  name: 'wasm',
  summary: 'Probe a wasm binary, generate stub imports, and instantiate with them.',
  usage: 'ta wasm --file <module.wasm> [--dry]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) { ctx.log.error('wasm requires --file <module.wasm> (or a positional path)'); return 2; }
    const abs = path.resolve(ctx.config.root, file);
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await fsp.readFile(abs)); } catch { ctx.log.error(`wasm: cannot read ${file}`); return 2; }
    const info = probe(bytes);
    if (info === null) { ctx.log.error(`wasm: ${file} is not a WebAssembly binary (bad magic)`); return 2; }

    const importsObj: Record<string, Record<string, unknown>> = {};
    const stubLines: string[] = [];
    let lastModule = '';
    for (const imp of info.imports) {
      const entry = importsObj[imp.module] ?? (importsObj[imp.module] = {});
      const s = stub(imp);
      entry[imp.field] = s.value;
      if (imp.module !== lastModule) {
        if (lastModule !== '') stubLines.push('  },');
        stubLines.push(`  ${imp.module}: {`);
        lastModule = imp.module;
      }
      stubLines.push(`    ${s.text},`);
    }
    if (lastModule !== '') stubLines.push('  },');
    const mem = info.memories[0] ?? null;

    let instantiated = false;
    let instantiateError: string | null = null;
    let liveBytes: number | null = null;
    let exportKinds: Record<string, string> = {};
    if (args.flags.dry === undefined) {
      try {
        const { instance } = await WebAssembly.instantiate(bytes, importsObj);
        instantiated = true;
        const ex = instance.exports as Record<string, unknown>;
        exportKinds = Object.fromEntries(Object.entries(ex).map(([k, v]) => [k, typeof v]));
        const memExp = ex.memory instanceof WebAssembly.Memory ? ex.memory : null;
        liveBytes = memExp ? memExp.buffer.byteLength : null;
      } catch (err) { instantiateError = err instanceof Error ? err.message : String(err); }
    }

    const report = {
      generatedAt: new Date().toISOString(), file, sections: info.sections,
      imports: info.imports.map((i) => ({ module: i.module, field: i.field, kind: KIND_NAMES[i.kind] ?? `kind-${i.kind}` })),
      exports: info.exports.map((e) => ({ name: e.name, kind: KIND_NAMES[e.kind] ?? `kind-${e.kind}`, index: e.index })),
      memory: mem ? { minPages: mem.minPages, maxPages: mem.maxPages, minBytes: mem.minPages * 65536 } : null,
      instantiated, instantiateError, liveMemoryBytes: liveBytes, exportKinds,
    };
    const artDir = ctx.config.artifactsDir;
    await fsp.mkdir(artDir, { recursive: true });
    await fsp.writeFile(path.join(artDir, 'wasm-report.json'), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
    await fsp.writeFile(
      path.join(artDir, 'wasm-imports.js'),
      `// generated by ta wasm — stub imports for ${file}\nexport function makeImports() {\n  return {\n${stubLines.join('\n')}\n  };\n}\n`,
      'utf8',
    );
    ctx.log.table([{ file, sections: info.sections.length, imports: info.imports.length, exports: info.exports.length, memoryPages: mem ? `${mem.minPages}${mem.maxPages !== null ? `..${mem.maxPages}` : ''}` : 'none', instantiated, liveMemoryBytes: liveBytes ?? '-' }]);
    for (const e of info.exports.slice(0, 40)) ctx.log.info(`wasm: export ${e.name} (${KIND_NAMES[e.kind] ?? 'kind'})`);
    if (instantiateError !== null) ctx.log.error(`wasm: instantiation failed — ${instantiateError}`);
    else if (liveBytes !== null) ctx.log.info(`wasm: instantiated; live memory ${liveBytes} bytes (${liveBytes / 65536} pages)`);
    ctx.log.info(`wasm: wrote wasm-report.json and wasm-imports.js (${info.imports.length} stubs) under ${artDir}`);
    return instantiateError !== null ? 1 : 0;
  },
};

const m: Module = {
  id: 'interop-wasm-loader',
  name: 'WASM Loader',
  category: 'interop',
  description: 'Instantiates wasm from a binary file with generated import stubs: probes sections, emits a stub imports module, instantiates, and reports the live memory view and export kinds.',
  keywords: ['wasm', 'webassembly', 'instantiate', 'imports', 'stubs', 'memory'],
  features: [
    { id: 'interop-wasm-loader:instantiate', name: 'Instantiate', description: 'Feeds the binary plus the generated stub imports object to WebAssembly.instantiate and reports export kinds from the live instance.', kind: 'command' },
    { id: 'interop-wasm-loader:import-stubs', name: 'Import stub generation', description: 'Every wasm import (func/table/memory/global) gets a typed stub value for live instantiation and a matching line in the generated wasm-imports.js module.', kind: 'generator' },
    { id: 'interop-wasm-loader:memory-view', name: 'Memory view', description: 'Decodes declared memory limits (min/max pages from the limits flags) and reports the instantiated memory buffer size in bytes and pages.', kind: 'command' },
    { id: 'interop-wasm-loader:probe', name: 'Binary probe', description: 'Hand-rolled magic check plus LEB128 section walk listing every section id, name and byte size, plus import/export tables.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(wasmCommand); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
