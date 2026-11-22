import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-unicode-bom-nel — invisible delimiters and line-break traps. BOM in
 * every position, NEL/LS/PS separators that JS string methods and JSON parsers
 * treat differently from CR/LF, NUL bytes that terminate C strings, and every
 * line-ending mix at once.
 */

const BOM = '\ufeff';
const NEL = '\u0085'; // next line
const LS = '\u2028';   // line separator
const PS = '\u2029';   // paragraph separator
const NUL = '\u0000';
const LINE_SEPS = ['\r\n', '\r', '\n', NEL, LS, PS] as const;

/** Splits on every separator ES knows, CRLF first so pairs count as one break. */
function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n|\u0085|\u2028|\u2029/);
}

const bomCorpus: Corpus = {
  id: 'fuzz-unicode-bom-nel:bom',
  name: 'BOM positions',
  category: 'unicode',
  description: 'U+FEFF as prefix, infix, suffix, key name, and stacked doubles — decoders that strip only a leading BOM diverge.',
  generate(rng: Rng): unknown {
    const body = rng.string(rng.int(2, 8));
    const kind = rng.int(0, 3);
    if (kind === 0) {
      // Leading + trailing: the trailing one survives every "strip BOM" implementation.
      return BOM + body + BOM + rng.string(rng.int(1, 4));
    }
    if (kind === 1) {
      // Mid-string BOM: nothing strips it, yet it is invisible in logs and diffs.
      const mid = rng.int(1, Math.max(1, body.length - 1));
      return body.slice(0, mid) + BOM + body.slice(mid);
    }
    if (kind === 2) {
      // BOM as an object key and as a property value: JSON round-trips keep both.
      const obj: Record<string, unknown> = {};
      obj[BOM + 'k' + String(rng.int(0, 9))] = body;
      obj[body.slice(0, 1)] = BOM;
      return obj;
    }
    // Stacked BOMs: some layers strip one, some loop, some keep them all.
    return BOM.repeat(rng.int(2, 3)) + body;
  },
};

const separatorCorpus: Corpus = {
  id: 'fuzz-unicode-bom-nel:separators',
  name: 'NEL / LS / PS and line-ending mix',
  category: 'unicode',
  description: 'All six line separators mixed in one text; JSON.stringify leaves LS/PS raw and legal.',
  generate(rng: Rng): unknown {
    let text = rng.string(rng.int(2, 8));
    for (let i = 0; i < rng.int(2, 6); i++) text += rng.pick(LINE_SEPS) + rng.string(rng.int(2, 8));
    const lines = splitLines(text);
    if (rng.bool()) {
      // JSON.stringify emits raw U+2028/U+2029: valid JSON, lethal to eval-style consumers.
      return { kind: 'json-lines', json: JSON.stringify(text), lineCount: lines.length };
    }
    return { kind: 'line-soup', text, lineCount: lines.length };
  },
};

const nulCorpus: Corpus = {
  id: 'fuzz-unicode-bom-nel:nul',
  name: 'Embedded NUL bytes',
  category: 'unicode',
  description: 'U+0000 at anchors, as record separator, as object key, and as the whole string.',
  generate(rng: Rng): unknown {
    const kind = rng.int(0, 3);
    if (kind === 0) {
      // NUL at all three anchor positions.
      return NUL + rng.string(rng.int(1, 5)) + NUL + rng.string(rng.int(1, 5)) + NUL;
    }
    if (kind === 1) {
      // NUL-separated records: C-string consumers silently see only the first record.
      const n = rng.int(2, 5);
      let text = '';
      for (let i = 0; i < n; i++) text += (i ? NUL : '') + rng.string(rng.int(1, 4));
      return { kind: 'nul-records', text, records: n };
    }
    if (kind === 2) {
      // NUL as a key and as a double-NUL key.
      const o: Record<string, unknown> = {};
      o[NUL] = 'value';
      o[NUL + NUL] = rng.int(0, 99);
      return o;
    }
    // All-NUL string: nonzero length, zero visible glyphs.
    return NUL.repeat(rng.int(3, 12));
  },
};

const m: Module = {
  id: 'fuzz-unicode-bom-nel',
  name: 'BOM / NEL Fuzzer',
  category: 'fuzz',
  description: 'BOM at every position, NEL/LS/PS separators, NUL bytes, and six-way line-ending mixes.',
  keywords: ['bom', 'nel', 'unicode', 'line-endings', 'nul', 'fuzz'],
  features: [
    { id: 'fuzz-unicode-bom-nel:bom-positions', name: 'BOM positions', description: 'U+FEFF prefix, infix, suffix, key, and stacked forms.', kind: 'corpus' },
    { id: 'fuzz-unicode-bom-nel:nel-ls-ps', name: 'NEL / LS / PS', description: 'U+0085, U+2028, U+2029 as live separators inside strings and raw in JSON output.', kind: 'corpus' },
    { id: 'fuzz-unicode-bom-nel:nul-bytes', name: 'NUL bytes', description: 'Embedded U+0000 at anchors, between records, as keys, and as whole strings.', kind: 'corpus' },
    { id: 'fuzz-unicode-bom-nel:line-ending-mix', name: 'Line-ending mix', description: 'CRLF, CR, LF, NEL, LS, and PS shuffled through one payload with a computed line count.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(bomCorpus);
    ctx.registerCorpus(separatorCorpus);
    ctx.registerCorpus(nulCorpus);
  },
};

export default m;
