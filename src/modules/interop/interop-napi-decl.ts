import type { Module, PortTransform } from '../../types.js';

/**
 * interop-napi-decl — lifts `// napi: <name>(<params>): <ret> [owned|async]`
 * symbol-table comments out of the ported source and appends a reversible,
 * comment-fenced `.d.ts` declaration block: one `export declare function`
 * per symbol, overload sets for repeated names, caller-owned buffer
 * lifetimes paired with a `<name>_free` release declaration, and
 * Promise-wrapped results for async entry points.
 */

interface NapiParam { name: string; type: string; optional: boolean }
interface NapiSig {
  name: string; params: NapiParam[]; ret: string;
  owned: boolean; async: boolean; line: number;
}

const NAPI_LINE = /^\s*\/\/\s*napi:\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\((.*)\)\s*(?::\s*([^[\]]+?))?\s*(\[.*\])?\s*$/;

const TYPE_ALIASES: Record<string, string> = {
  str: 'string', string: 'string', num: 'number', number: 'number',
  int: 'number', float: 'number', double: 'number', i32: 'number', f64: 'number',
  bool: 'boolean', boolean: 'boolean', bigint: 'bigint',
  buffer: 'Buffer', buf: 'Buffer', ptr: 'Buffer', handle: 'Buffer',
  object: 'Record<string, unknown>', any: 'unknown', void: 'void',
};

function normType(raw: string): string {
  const t = raw.trim();
  if (t === '') return 'unknown';
  return TYPE_ALIASES[t.toLowerCase()] ?? t;
}

function parseParams(raw: string): NapiParam[] {
  const out: NapiParam[] = [];
  for (const chunk of raw.split(',')) {
    const c = chunk.trim();
    if (c === '') continue;
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)(\??)\s*:\s*(.+)$/.exec(c);
    out.push(m
      ? { name: m[1] ?? 'arg', type: normType(m[3] ?? 'unknown'), optional: m[2] === '?' }
      : { name: c.replace(/[?:]/g, ''), type: 'unknown', optional: c.includes('?') });
  }
  return out;
}

function sigText(s: NapiSig): string {
  const params = s.params.map((p) => `${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
  let ret = s.ret;
  if (s.async && !/^Promise</.test(ret)) ret = `Promise<${ret}>`;
  return `export declare function ${s.name}(${params}): ${ret};`;
}

function appendBlock(source: string, lines: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}// ta-napi-decl BEGIN\n${lines.join('\n')}\n// ta-napi-decl END\n`;
}

const transform: PortTransform = {
  id: 'interop-napi-decl:dts-emit',
  name: 'NAPI .d.ts declaration emitter',
  description: 'Emits a comment-fenced .d.ts block from `// napi:` symbol-table comments, with overload sets, owned-buffer lifetimes and async results.',
  transform(source) {
    const sigs: NapiSig[] = [];
    const lines = source.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = NAPI_LINE.exec(lines[i] ?? '');
      if (!m) continue;
      const flags = (m[4] ?? '').replace(/[[\]]/g, '').split(',').map((f) => f.trim()).filter((f) => f !== '');
      sigs.push({
        name: m[1] ?? 'unnamed',
        params: parseParams(m[2] ?? ''),
        ret: normType(m[3] ?? 'void'),
        owned: flags.includes('owned'),
        async: flags.includes('async'),
        line: i + 1,
      });
    }
    const groups = new Map<string, NapiSig[]>();
    for (const s of sigs) {
      const bucket = groups.get(s.name) ?? [];
      bucket.push(s);
      groups.set(s.name, bucket);
    }
    const out: string[] = [`// generated .d.ts for ${sigs.length} napi symbol(s) over ${groups.size} name(s), scanned ${lines.length} line(s)`];
    for (const [name, bucket] of groups) {
      bucket.forEach((s, idx) => {
        const overloadNote = bucket.length > 1 ? ` // overload ${idx + 1}/${bucket.length}` : '';
        out.push(`// ${sigText(s)}${overloadNote}`);
        if (s.owned) out.push(`// /** lifetime: ${name} returns a caller-owned buffer (source line ${s.line}) — release with ${name}_free() */`);
        if (s.async) out.push(`// /** async: resolves from the libuv loop; never block the JS thread waiting for ${name} */`);
      });
      if (bucket.some((s) => s.owned)) {
        out.push(`// export declare function ${name}_free(handle: Buffer): void; // paired release for owned buffers`);
      }
    }
    if (sigs.length === 0) out.push('// no `// napi:` symbol-table lines found — nothing to declare');
    return appendBlock(source, out);
  },
};

const m: Module = {
  id: 'interop-napi-decl',
  name: 'NAPI Decls',
  category: 'interop',
  description: 'Generates .d.ts declarations for napi addons from `// napi:` symbol-table comments — overload sets, owned-buffer lifetimes with paired free functions, and async Promise results.',
  keywords: ['napi', 'dts', 'addon', 'overloads', 'lifetimes', 'async'],
  features: [
    { id: 'interop-napi-decl:symbols', name: 'Symbol declarations', description: 'Every `// napi: name(params): ret` line becomes an `export declare function` with normalized TypeScript parameter types.', kind: 'transform' },
    { id: 'interop-napi-decl:overloads', name: 'Overload sets', description: 'Symbols sharing a name are grouped and annotated `overload i/n`, emitting a legal TS overload set.', kind: 'transform' },
    { id: 'interop-napi-decl:lifetimes', name: 'Buffer lifetimes', description: 'The [owned] flag marks caller-owned buffers, documents ownership at the recorded source line, and emits the paired `<name>_free(handle)` release declaration.', kind: 'generator' },
    { id: 'interop-napi-decl:async-results', name: 'Async results', description: 'The [async] flag wraps the return type in Promise<T> (unless already a Promise) with a note that the value resolves from the libuv loop thread.', kind: 'transform' },
  ],
  register(ctx) {
    try { ctx.registerPortTransform(transform); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
