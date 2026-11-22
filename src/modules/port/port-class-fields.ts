import type { Module, PortTransform } from '../../types.js';

/**
 * port-class-fields — scans class bodies for field declarations and
 * constructor `this.x = ...` assignments, then appends a marker block that
 * normalizes the field semantics for the TS port: initialization order with
 * collisions called out, `declare` recommendations for constructor-assigned
 * fields (they dodge the [[Define]]-over-inherited-property hazard), and a
 * useDefineForClassFields note explaining define vs set semantics.
 */
const MARKER_ID = 'port-class-fields:fields';

const markBegin = (id: string): string => `// >>> typescript-anything: ${id} >>>`;
const markEnd = (id: string): string => `// <<< typescript-anything: ${id} <<<`;

function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface Field { name: string; line: number; initialized: boolean }
interface ClassScan {
  name: string; line: number; extendsBase: boolean;
  fields: Field[]; ctorLine: number | null; ctorAssigns: Array<{ name: string; line: number }>;
}

const CLASS_RE = /^[ \t]*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/;
const FIELD_RE = /^[ \t]*(?:(?:public|private|protected|readonly|static)\s+)*(#[A-Za-z_$][\w$]*|[A-Za-z_$][\w$]*)\s*(=[^=;]*)?;?\s*$/;
const STATEMENT_KEYWORDS = /^(?:return|if|for|while|switch|throw|break|continue|const|let|var|import|export|class|function|constructor|get|set|static|async|new|delete|typeof|await|yield|do|else|try|catch|finally|super)\b/;
const CTOR_RE = /^[ \t]*(?:constructor\s*\()/;

/** Field declarations only: no parens (methods), no statement keywords. */
function isFieldLine(line: string): boolean {
  if (!FIELD_RE.test(line) || STATEMENT_KEYWORDS.test(line.trim())) return false;
  if (line.includes('(') || line.includes(')')) return false;
  const name = (line.match(FIELD_RE) ?? [])[1] ?? '';
  return name.length > 0;
}

/** Find the matching close-brace line index for the block opening at/after `start`. */
function blockEnd(lines: string[], start: number): number {
  let depth = 0;
  let seenOpen = false;
  for (let i = start; i < Math.min(lines.length, start + 400); i++) {
    for (const ch of lines[i] ?? '') {
      if (ch === '{') { depth++; seenOpen = true; }
      else if (ch === '}') depth--;
    }
    if (seenOpen && depth <= 0) return i;
  }
  return Math.min(lines.length - 1, start + 400);
}

function scanClasses(lines: string[]): ClassScan[] {
  const found: ClassScan[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = CLASS_RE.exec(lines[i] ?? '');
    if (!m) continue;
    const body = blockEnd(lines, i);
    const scan: ClassScan = {
      name: m[1] ?? '<Class>',
      line: i + 1,
      extendsBase: /\bextends\b/.test(lines[i] ?? ''),
      fields: [],
      ctorLine: null,
      ctorAssigns: [],
    };
    for (let j = i + 1; j <= body; j++) {
      const line = lines[j] ?? '';
      if (CTOR_RE.test(line) && scan.ctorLine === null) {
        scan.ctorLine = j + 1;
        const ctorEnd = blockEnd(lines, j);
        for (let k = j; k <= ctorEnd; k++) {
          const assign = /this\.([A-Za-z_$][\w$]*)\s*=[^=]/.exec(lines[k] ?? '');
          if (assign) scan.ctorAssigns.push({ name: assign[1] ?? '', line: k + 1 });
        }
      }
      if (isFieldLine(line)) {
        const name = (line.match(FIELD_RE) ?? [])[1] ?? '';
        scan.fields.push({ name: name.replace(/^#/, '#'), line: j + 1, initialized: /=/.test(line) });
      }
    }
    found.push(scan);
  }
  return found;
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Class field normalizer',
  description:
    'Scans class bodies for field declarations and constructor assignments, then appends a marker block normalizing field semantics: init order, collisions, declare recommendations, and define-vs-set guidance.',
  transform(source) {
    const lines = source.split('\n');
    const classes = scanClasses(lines);
    const out: string[] = [
      `/** class fields — ${classes.length} class(es), ${classes.reduce((a, c) => a + c.fields.length, 0)} field(s) normalized for TS semantics */`,
      `// semantics: with target ES2022 (and useDefineForClassFields defaulting to true) every field uses [[Define]] on the instance — Babel loose mode used [[Set]], which calls inherited setters instead`,
    ];
    if (!classes.length) {
      out.push('// no class declarations detected — nothing to normalize');
    } else {
      out.push('// use define: keep useDefineForClassFields: true in tsconfig so the port matches ES2022 class semantics instead of the legacy set-shaped behavior');
    }
    for (const c of classes) {
      out.push(`// class ${c.name} (L${c.line}${c.extendsBase ? ', extends a base' : ''}): ${c.fields.length} field(s), ${c.ctorAssigns.length} constructor assignment(s)`);
      if (c.fields.length) {
        out.push(`//   order: field initializers run in textual order at construction — ${c.fields.map((f) => `${f.name} (L${f.line})`).join(' -> ') || 'none'}`);
      }
      for (const f of c.fields) {
        if (!f.initialized) {
          const ctorHit = c.ctorAssigns.find((a) => a.name === f.name);
          if (ctorHit) {
            out.push(`//   declare ${f.name}: assign-only-in-constructor field — declare ${f.name}: <T> in the class body so TS emits no [[Define]]${c.extendsBase ? ' (protects the inherited property path)' : ' (avoids a redundant define)'}; the constructor keeps the assignment at L${ctorHit.line}`);
          }
        }
        const collision = c.ctorAssigns.find((a) => a.name === f.name);
        if (f.initialized && collision) {
          out.push(`//   collision on ${f.name}: the field initializer runs first ([[Define]]), then the constructor assignment at L${collision.line} overwrites it — the constructor value wins`);
        }
      }
      const declared = new Set(c.fields.map((f) => f.name));
      const ghosts = c.ctorAssigns.filter((a) => !declared.has(a.name));
      for (const g of ghosts.slice(0, 8)) {
        out.push(`//   undeclared ${g.name}: assigned in the constructor (L${g.line}) with no matching class field — declare ${g.name}: <T> to keep the port explicit`);
      }
    }
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-class-fields',
  name: 'Class Fields',
  category: 'port',
  description: 'Normalizes class field semantics for the TS port: initialization order with constructor collisions, declare recommendations for assign-only fields, and useDefineForClassFields define-vs-set guidance in a reversible marker block.',
  keywords: ['class', 'fields', 'define', 'declare', 'semantics', 'port'],
  features: [
    { id: 'port-class-fields:use-define', name: 'Use define', description: 'Emits the useDefineForClassFields: true policy line and flags extending classes whose fields would [[Define]] over inherited properties — the exact hazard define semantics introduces.', kind: 'policy' },
    { id: 'port-class-fields:declare', name: 'Declare recommendation', description: 'Fields without initializers that are assigned in the constructor get an explicit declare name: <T> recommendation so the emitted TS performs no define and keeps the constructor assignment.', kind: 'transform' },
    { id: 'port-class-fields:order', name: 'Initialization order', description: 'Field initializers are listed in textual order (the real execution order at construction) and constructor assignments are placed after them; field-vs-constructor collisions are named with the winning side.', kind: 'detector' },
    { id: 'port-class-fields:semantics-note', name: 'Semantics note', description: 'Every block carries the define-vs-set semantics note (ES2022 [[Define]] vs Babel loose [[Set]]) plus undeclared constructor assignments surfaced as declare candidates.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
