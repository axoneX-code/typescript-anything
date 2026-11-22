import type { Module, PortTransform } from '../../types.js';

/**
 * port-getter-emit — scans the source for `get name()` / `set name(v)`
 * accessors in both class bodies and object literals, sketches each getter's
 * return type from its first `return <literal>`, pairs getters with setters,
 * and appends a marker block with the TS accessor declarations, read-only
 * notes for unpaired getters, enumerability annotations (class accessors are
 * non-enumerable, object-literal accessors are enumerable), and explicit
 * Object.defineProperty forms.
 */
const MARKER_ID = 'port-getter-emit:accessors';

const markBegin = (id: string): string => `// >>> typescript-anything: ${id} >>>`;
const markEnd = (id: string): string => `// <<< typescript-anything: ${id} <<<`;

function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface Accessor { name: string; line: number; kind: 'get' | 'set'; ctx: 'class' | 'object' }

const ACCESSOR_RE = /^[ \t]*(?:(?:public|private|protected|static|readonly)\s+)*(get|set)\s+([A-Za-z_$][\w$]*)\s*\(/;
const CLASS_OPEN_RE = /^[ \t]*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+[A-Za-z_$][\w$]*/;

/** Primitive-ish sketch of the getter body's first `return <literal>` (scan starts on the getter line itself). */
function sketchReturn(lines: string[], fromIdx: number): string {
  const end = Math.min(lines.length, fromIdx + 60);
  for (let i = fromIdx; i < end; i++) {
    const line = lines[i] ?? '';
    if (/\breturn\s+['"`]/.test(line)) return 'string';
    if (/\breturn\s+-?\d+(?:\.\d+)?\b/.test(line)) return 'number';
    if (/\breturn\s+(?:true|false)\b/.test(line)) return 'boolean';
    if (/\breturn\s+null\b/.test(line)) return 'null';
    if (/\breturn\s+\[/.test(line)) return 'unknown[]';
    if (/\breturn\s+\{/.test(line)) return 'Record<string, unknown>';
    if (/\breturn\b/.test(line)) return 'unknown';
  }
  return 'unknown';
}

function scanAccessors(lines: string[]): Accessor[] {
  const found: Accessor[] = [];
  let classDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const am = ACCESSOR_RE.exec(line);
    if (am) {
      found.push({
        name: am[2] ?? '',
        line: i + 1,
        kind: (am[1] === 'get' ? 'get' : 'set') as 'get' | 'set',
        ctx: classDepth > 0 ? 'class' : 'object',
      });
    }
    if (CLASS_OPEN_RE.test(line)) classDepth = braceDepth + 1;
    for (const ch of line) {
      if (ch === '{') braceDepth++;
      else if (ch === '}') {
        braceDepth--;
        if (classDepth > 0 && braceDepth < classDepth) classDepth = 0;
      }
    }
  }
  return found;
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Accessor emitter',
  description:
    'Detects get/set accessors in classes and object literals and appends a marker block with TS accessor declarations, return-type sketches, read-only notes, and enumerability annotations.',
  transform(source) {
    const lines = source.split('\n');
    const accessors = scanAccessors(lines);
    const out: string[] = [
      `/** accessor emit — ${accessors.length} accessor(s) detected (get/set pairs, types, enumerability) */`,
      `// enumerability: class accessors are NON-enumerable by default; object-literal accessors are ENUMERABLE — verify Object.keys / JSON.stringify expectations after the port`,
    ];
    if (!accessors.length) {
      out.push('// no accessors detected — nothing to emit');
      return appendMarked(source, MARKER_ID, out);
    }
    const byKey = new Map<string, Accessor[]>();
    for (const a of accessors) {
      const list = byKey.get(`${a.ctx}:${a.name}`) ?? [];
      list.push(a);
      byKey.set(`${a.ctx}:${a.name}`, list);
    }
    for (const [key, group] of byKey) {
      const getter = group.find((a) => a.kind === 'get');
      const setter = group.find((a) => a.kind === 'set');
      const name = group[0]?.name ?? key;
      const ctx = group[0]?.ctx ?? 'object';
      const enumFlag = ctx === 'class' ? 'false' : 'true';
      if (getter) {
        const t = sketchReturn(lines, getter.line - 1);
        if (setter) {
          out.push(`// get/set pair '${name}' (${ctx} member, getter L${getter.line}, setter L${setter.line}): get ${name}(): ${t}; set ${name}(v: ${t});`);
          out.push(`//   explicit form: Object.defineProperty(<target>, '${name}', { get, set, enumerable: ${enumFlag}, configurable: true }) — the commented defineProperty pins enumerability explicitly`);
        } else {
          out.push(`// read-only accessor '${name}' (${ctx} member, getter L${getter.line}): get ${name}(): ${t}; — no setter detected, emit none`);
          out.push(`//   read-only note: assignment to ${name} throws in strict mode; emitting a setter would widen the public surface of the port`);
          out.push(`//   explicit form: Object.defineProperty(<target>, '${name}', { get, enumerable: ${enumFlag}, configurable: true })`);
        }
      } else if (setter) {
        out.push(`// write-only accessor '${name}' (${ctx} member, setter L${setter.line}): set ${name}(v: unknown); — getter-less setter, reads return undefined`);
      }
      out.push(`//   annotation: /** @property {${getter ? 'T' : 'write-only'}} ${name} — ${ctx} accessor${getter && setter ? '' : getter ? ', read-only' : ', write-only'} (enumerable: ${enumFlag}) */`);
    }
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-getter-emit',
  name: 'Getter Emit',
  category: 'port',
  description: 'Emits getters/setters in the port: get/set detection in classes and object literals, return-type sketches, read-only and write-only notes, and enumerability annotations with explicit defineProperty forms.',
  keywords: ['getter', 'setter', 'accessor', 'enumerable', 'port'],
  features: [
    { id: 'port-getter-emit:get', name: 'Getter emit', description: 'get name() accessors are detected in class bodies and object literals; each emits a commented TS declaration with the return type sketched from the first `return <literal>`.', kind: 'transform' },
    { id: 'port-getter-emit:set', name: 'Setter emit', description: 'set name(v) accessors pair with their getters by name and context; unpaired getters emit a read-only note and write-only setters are flagged as reads-return-undefined.', kind: 'transform' },
    { id: 'port-getter-emit:enumerable', name: 'Enumerability', description: 'Class accessors are annotated non-enumerable and object-literal accessors enumerable, with an explicit Object.defineProperty form pinning the flag so Object.keys/JSON.stringify behavior survives the port.', kind: 'policy' },
    { id: 'port-getter-emit:annotations', name: 'JSDoc annotations', description: 'Every accessor group gets a @property JSDoc annotation line documenting kind, context, and enumerability for downstream tooling.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
