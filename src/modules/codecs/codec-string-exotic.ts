import type { Codec, Module } from '../../types.js';

interface StringAudit {
  loneSurrogates: number;
  bom: number;
  bidiMarks: number;
  combiningMarks: number;
  nul: number;
  nel: number;
  lineSeparator: number;
  paragraphSeparator: number;
  otherControls: number;
}

const BIDI = new Set<number>([0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e]);

function audit(s: string): StringAudit {
  const out: StringAudit = {
    loneSurrogates: 0, bom: 0, bidiMarks: 0, combiningMarks: 0,
    nul: 0, nel: 0, lineSeparator: 0, paragraphSeparator: 0, otherControls: 0,
  };
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) out.loneSurrogates++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      const prev = i > 0 ? s.charCodeAt(i - 1) : 0;
      if (!(prev >= 0xd800 && prev <= 0xdbff)) out.loneSurrogates++;
    } else if (c === 0xfeff) out.bom++;
    else if (BIDI.has(c)) out.bidiMarks++;
    else if (c >= 0x0300 && c <= 0x036f) out.combiningMarks++;
    else if (c === 0x0000) out.nul++;
    else if (c === 0x0085) out.nel++;
    else if (c === 0x2028) out.lineSeparator++;
    else if (c === 0x2029) out.paragraphSeparator++;
    else if (c < 0x20 || c === 0x007f) out.otherControls++;
  }
  return out;
}

function isExotic(a: StringAudit): boolean {
  return a.loneSurrogates > 0 || a.bom > 0 || a.bidiMarks > 0 || a.combiningMarks > 0
    || a.nul > 0 || a.nel > 0 || a.lineSeparator > 0 || a.paragraphSeparator > 0 || a.otherControls > 0;
}

const m: Module = {
  id: 'codec-string-exotic',
  name: 'Exotic String Audit Codec',
  category: 'codecs',
  description: 'Audits strings containing exotic code points (lone surrogates, BOM, bidi controls, combining marks, NUL/NEL/line separators), keeping the raw code units byte-exact inside an audit envelope.',
  keywords: ['string', 'surrogates', 'bidi', 'bom', 'codec'],
  features: [
    { id: 'codec-string-exotic:lone-surrogates', name: 'Lone surrogates', description: 'Unpaired UTF-16 surrogate code units are preserved verbatim; JSON.stringify emits well-formed \\uD800 escapes that parse back to the exact same code units.', kind: 'codec' },
    { id: 'codec-string-exotic:bom-preserve', name: 'BOM preservation', description: 'U+FEFF occurrences are counted and preserved byte-exact so leading BOM drift between record and replay is detectable.', kind: 'codec' },
    { id: 'codec-string-exotic:bidi-controls', name: 'Bidi controls', description: 'RTL/LTR marks and isolates (U+061C, U+200E/F, U+202A-E) are counted so invisible reflow attacks and direction flips surface in diffs.', kind: 'codec' },
    { id: 'codec-string-exotic:invisible-chars', name: 'Invisible characters', description: 'NUL, NEL (U+0085), U+2028/U+2029 separators, other C0/C1 controls, and combining marks are tallied in the audit block.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-string-exotic',
      name: 'Exotic String Audit Codec',
      detect(value: unknown): boolean {
        return typeof value === 'string' && isExotic(audit(value as string));
      },
      encode(value: unknown): unknown {
        const raw = value as string;
        return { kind: 'string-exotic', raw, audit: audit(raw) };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; raw?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'string-exotic' || typeof d.raw !== 'string') {
          return { $unknownCodecPayload: data };
        }
        return d.raw;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
