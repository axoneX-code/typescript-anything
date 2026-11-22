import type { Module, PortTransform } from '../../types.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-jsdoc-extractor — lifts JSDoc `@param {T}` / `@returns {T}` type tags
 * out of the source and appends a reversible marker block that summarizes
 * the found tags per documented (exported) function, with line numbers and
 * normalized TypeScript type forms. Pure source -> source; the original text
 * is untouched.
 */
const MARKER_ID = 'port-jsdoc-extractor:jsdoc-evidence';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface ParamTag { name: string; type: string; optional: boolean }
interface DocEntry { symbol: string; line: number; exported: boolean; params: ParamTag[]; returns: string | null }

const SYM_FN_RE = /\b(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)/;
const SYM_CLASS_RE = /\bclass\s+([A-Za-z_$][A-Za-z0-9_$]*)/;
const SYM_ARROW_RE = /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=/;

const TYPE_MAP: Record<string, string> = {
  string: 'string', str: 'string', number: 'number', num: 'number',
  int: 'number /* int */', integer: 'number /* int */', float: 'number', double: 'number',
  boolean: 'boolean', bool: 'boolean', bigint: 'bigint', symbol: 'symbol',
  object: 'Record<string, unknown>', array: 'unknown[]',
  function: '(...args: unknown[]) => unknown', fn: '(...args: unknown[]) => unknown',
  promise: 'Promise<unknown>', any: 'unknown', mixed: 'unknown', void: 'void',
  null: 'null', undefined: 'undefined', never: 'never', date: 'Date',
  regexp: 'RegExp', map: 'Map<unknown, unknown>', set: 'Set<unknown>', error: 'Error',
};

function normalizeType(raw: string): string {
  const t = raw.trim().replace(/\s+/g, ' ');
  if (!t) return 'unknown';
  const mapped = TYPE_MAP[t.toLowerCase()];
  if (mapped !== undefined) return mapped;
  const dotArray = /^Array\.<(.+)>$/.exec(t);
  if (dotArray) return `${normalizeType(dotArray[1] ?? 'unknown')}[]`;
  if (/^(?:Array|Promise|Map|Set|ReadonlyArray)<.+>$/.test(t)) return t;
  return t;
}

function extractTags(blockLines: string[]): { params: ParamTag[]; returns: string | null } {
  const text = blockLines.join('\n');
  const params: ParamTag[] = [];
  let returns: string | null = null;
  let m: RegExpExecArray | null;
  const paramRe = /@param\s+(?:\{([^}]*)\}\s+)?(\[[^\]]+\]|[A-Za-z_$][A-Za-z0-9_$]*)/g;
  while ((m = paramRe.exec(text)) !== null) {
    const nameRaw = m[2] ?? '';
    if (!nameRaw) continue;
    params.push({
      name: nameRaw.replace(/[[\]]/g, ''),
      type: normalizeType(m[1] ?? 'unknown'),
      optional: nameRaw.startsWith('['),
    });
  }
  const returnRe = /@returns?\s+(?:\{([^}]*)\})/g;
  while ((m = returnRe.exec(text)) !== null) returns = normalizeType(m[1] ?? 'unknown');
  return { params, returns };
}

/** Line-based JSDoc block scan (comment-only, so it can never corrupt code). */
function scanJsdoc(source: string): { entries: DocEntry[]; blocks: number } {
  const lines = source.split('\n');
  const entries: DocEntry[] = [];
  let blocks = 0;
  let i = 0;
  while (i < lines.length) {
    const trimmed = (lines[i] ?? '').trim();
    if (!trimmed.startsWith('/**')) { i++; continue; }
    blocks++;
    const startLine = i + 1;
    const block: string[] = [lines[i] ?? ''];
    if (!trimmed.includes('*/')) {
      i++;
      while (i < lines.length && !(lines[i] ?? '').includes('*/')) { block.push(lines[i] ?? ''); i++; }
      if (i < lines.length) block.push(lines[i] ?? '');
    }
    i++;
    let symbol = '(unnamed)';
    let exported = false;
    let lookahead = i;
    let seen = 0;
    while (lookahead < lines.length && seen < 4) {
      const l = lines[lookahead] ?? '';
      if (l.trim() === '') { lookahead++; continue; }
      seen++;
      if (/^\s*export\b/.test(l)) exported = true;
      const hit = SYM_FN_RE.exec(l) ?? SYM_CLASS_RE.exec(l) ?? SYM_ARROW_RE.exec(l);
      if (hit) { symbol = hit[1] ?? symbol; break; }
      lookahead++;
    }
    const { params, returns } = extractTags(block);
    if (params.length > 0 || returns !== null) {
      entries.push({ symbol, line: startLine, exported, params, returns });
    }
  }
  return { entries, blocks };
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'JSDoc type-tag extractor',
  description:
    'Appends a marker block listing every JSDoc @param/@returns type tag found in the file, per documented symbol, with line numbers and normalized TypeScript types.',
  transform(source) {
    const { entries, blocks } = scanJsdoc(source);
    const lines: string[] = ['/** @jsdoc-evidence */'];
    if (!entries.length) {
      lines.push(`// scanned ${blocks} JSDoc block(s) across ${source.split('\n').length} line(s): no @param/@returns type tags found`);
    } else {
      const paramTotal = entries.reduce((a, e) => a + e.params.length, 0);
      const retTotal = entries.filter((e) => e.returns !== null).length;
      const exportedTotal = entries.filter((e) => e.exported).length;
      lines.push(
        `// jsdoc-evidence: ${entries.length} documented symbol(s) (${exportedTotal} exported), ` +
        `${paramTotal} @param tag(s), ${retTotal} @returns tag(s), from ${blocks} block(s)`,
      );
      for (const e of entries) {
        const params = e.params.map((p) => `@param ${p.name}${p.optional ? '?' : ''}: ${p.type}`).join(', ');
        const ret = e.returns !== null ? `; @returns ${e.returns}` : '';
        lines.push(`// ${e.symbol} (line ${e.line}${e.exported ? ', exported' : ''}): ${params}${ret}`);
      }
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-jsdoc-extractor',
  name: 'JSDoc Type-Tag Extractor',
  category: 'port',
  description:
    'Extracts JSDoc @param/@returns type tags from the source and appends a per-symbol evidence summary block with line numbers and normalized TypeScript types.',
  keywords: ['jsdoc', 'param', 'returns', 'types', 'port'],
  features: [
    { id: 'port-jsdoc-extractor:param-tags', name: 'Param tags', description: 'Every @param {T} name tag inside a JSDoc block is captured with its declared type and optionality ([name] brackets).', kind: 'transform' },
    { id: 'port-jsdoc-extractor:returns-tags', name: 'Returns tags', description: '@returns/@return {T} tags are captured per documented symbol; brace-less occurrences are not guessed at and are ignored.', kind: 'transform' },
    { id: 'port-jsdoc-extractor:typetags-normalize', name: 'Type tag normalization', description: 'Closure-style tags (String, Number, int, Array.<T>, Array, Object, Promise, any) are rewritten to TypeScript forms (string, number /* int */, T[], unknown[], Record<string, unknown>, unknown).', kind: 'utility' },
    { id: 'port-jsdoc-extractor:lineno-report', name: 'Line-number report', description: 'Each summarized symbol carries the 1-based line number of its JSDoc block plus an exported flag detected from the following declaration line.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
