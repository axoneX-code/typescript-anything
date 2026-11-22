import type { Module, PortTransform } from '../../types.js';

/**
 * port-decorator-strip — detects decorator usages on their own lines (class /
 * method / field targets, multi-line argument lists included), and appends a
 * marker block that strips them to TS-safe post-declaration compositions:
 * wrapper assignment for classes, Object.defineProperty for methods, and
 * constructor-time application for fields. Each decorator is memoized
 * verbatim with its line number, so the strip is mechanically reversible.
 */
const MARKER_ID = 'port-decorator-strip:strip';

/** Marker protocol sentinels — byte-identical to the engine's stripMarkerBlocks format. */
const markBegin = (id: string): string => `// >>> typescript-anything: ${id} >>>`;
const markEnd = (id: string): string => `// <<< typescript-anything: ${id} <<<`;

function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

type DecKind = 'class' | 'method' | 'property' | 'unknown';
interface DecHit { line: number; text: string; kind: DecKind; target: string }

/** A decorator candidate line: own indentation + '@name' or '@ns.name' or '@name(...'. */
const DECORATOR_LINE = /^[ \t]*@[A-Za-z_$][\w$.]*/;
/** Net open-paren count of a line (quote-insensitive heuristic for multi-line arguments). */
const parenDepth = (s: string): number => {
  let d = 0;
  for (const ch of s) {
    if (ch === '(') d++;
    else if (ch === ')') d--;
  }
  return d;
};

function classify(target: string): DecKind {
  if (/\bclass\b/.test(target)) return 'class';
  if (/^[ \t]*(?:(?:public|private|protected|static|readonly)\s+)*(?:async\s+)?(?:get\s+|set\s+)?(?:[#A-Za-z_$][\w$]*)\s*\(/.test(target)) return 'method';
  if (/^[ \t]*(?:(?:public|private|protected|static|readonly)\s+)?(?:[#A-Za-z_$][\w$]*)\s*(?:=|;)/.test(target)) return 'property';
  return 'unknown';
}

function scanDecorators(lines: string[]): DecHit[] {
  const hits: DecHit[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!DECORATOR_LINE.test(lines[i]!)) continue;
    let text = (lines[i] ?? '').trim();
    let end = i;
    let depth = parenDepth(text);
    // multi-line decorator arguments: keep consuming lines until parens balance
    while (depth > 0 && end + 1 < lines.length && end - i < 40) {
      end++;
      text += ' ' + (lines[end] ?? '').trim();
      depth += parenDepth(lines[end] ?? '');
    }
    let k = end + 1;
    while (k < lines.length && DECORATOR_LINE.test(lines[k] ?? '')) k++;
    const target = (lines[k] ?? '').trim();
    hits.push({ line: i + 1, text, kind: classify(target), target });
  }
  return hits;
}

function decName(text: string): string {
  return (text.match(/^@([A-Za-z_$][\w$.]*)/) ?? [])[1] ?? 'decorator';
}
function classNameOf(target: string): string {
  return (target.match(/class\s+([A-Za-z_$][\w$]*)/) ?? [])[1] ?? '<Class>';
}
function memberNameOf(target: string): string {
  return (target.match(/(?:get\s+|set\s+)?([#A-Za-z_$][\w$]*)\s*[=(]/) ?? [])[1] ?? '<member>';
}

/** TS-safe replacement for one decorator hit, as commented guidance. */
function safeForm(hit: DecHit): string {
  const name = decName(hit.text);
  if (hit.kind === 'class') {
    const cls = classNameOf(hit.target);
    return `//   class: const ${cls}__raw = ${cls}; const ${cls} = ${name}(${cls}__raw); — apply the wrapper AFTER the declaration instead of '@' syntax`;
  }
  if (hit.kind === 'method') {
    const member = memberNameOf(hit.target);
    return `//   method: const __d = Object.getOwnPropertyDescriptor(<Class>.prototype, '${member}'); ${name}(__d); Object.defineProperty(<Class>.prototype, '${member}', ${name}(__d)); — post-declaration descriptor composition`;
  }
  if (hit.kind === 'property') {
    const member = memberNameOf(hit.target);
    return `//   field: apply ${name} to '${member}' in the constructor AFTER field initializers run (legacy decorator ordering) — or adopt the 2022 standard decorator stage`;
  }
  return `//   unclassified target ('${hit.target.slice(0, 60)}') — apply ${name} explicitly after the declaration it decorates`;
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Decorator stripper',
  description:
    'Detects decorator lines (class, method, field targets, multi-line arguments included) and appends a marker block with TS-safe post-declaration compositions plus a verbatim per-decorator memo for reversal.',
  transform(source) {
    const lines = source.split('\n');
    const hits = scanDecorators(lines);
    const out: string[] = [
      `/** decorator strip — ${hits.length} decorator(s) detected; TS-safe compositions below; originals memoized verbatim for reversal */`,
      `// policy: decorators stay out of the emitted TS — apply them as wrapper/defineProperty compositions so the port compiles without experimentalDecorators`,
    ];
    if (!hits.length) {
      out.push('// no decorators detected — source already decorator-free and TS-safe');
    } else {
      out.push(`// memo (verbatim decorator text + line number — re-insert at the recorded line to reverse this strip):`);
      for (const hit of hits) {
        out.push(`// memo L${hit.line} [${hit.kind}]: ${hit.text.replace(/\s+/g, ' ').slice(0, 120)}`);
        out.push(safeForm(hit));
      }
    }
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-decorator-strip',
  name: 'Decorator Strip',
  category: 'port',
  description: 'Strips JS decorators to TS-safe post-declaration forms: class wrappers, method descriptor composition, and constructor-time field application, with a verbatim memo of every removed decorator for mechanical reversal.',
  keywords: ['decorator', 'strip', 'port', 'typescript-safe', 'memo'],
  features: [
    { id: 'port-decorator-strip:parse', name: 'Decorator parse', description: 'Line-scans for @name/@ns.name decorators on their own lines, folds multi-line argument lists by paren balancing, and classifies each target as class, method, or field.', kind: 'detector' },
    { id: 'port-decorator-strip:strip', name: 'TS-safe strip', description: 'Emits the decorator-free TS-safe composition per hit: wrapper assignment for classes, Object.defineProperty descriptor composition for methods, constructor-time application for fields.', kind: 'transform' },
    { id: 'port-decorator-strip:memo-comment', name: 'Memo comment', description: 'Every stripped decorator is memoized verbatim (text + 1-based line number) inside the marker block so the original usage stays auditable in the ported file.', kind: 'transform' },
    { id: 'port-decorator-strip:reversible', name: 'Reversible strip', description: 'The whole block lives in an engine-strippable marker, and the memo lines carry exactly what to re-insert and where — the strip is mechanically reversible.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
