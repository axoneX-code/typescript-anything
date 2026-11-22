import type { Codec, Module } from '../../types.js';

const m: Module = {
  id: 'codec-regexp-flags',
  name: 'RegExp Flags Codec',
  category: 'codecs',
  description: 'Records RegExp source and flags verbatim plus sticky lastIndex, property-escape hints, and unicode-mode (u/v) classification, reconstructing with exact flag sets.',
  keywords: ['regexp', 'flags', 'sticky', 'unicode', 'codec'],
  features: [
    { id: 'codec-regexp-flags:flag-roundtrip', name: 'Flag round-trip', description: 'The flags string (d g i m s u v y in canonical order) is captured and re-applied verbatim, so exotic combinations like /gv reconstruct exactly.', kind: 'codec' },
    { id: 'codec-regexp-flags:sticky-lastindex', name: 'Sticky lastIndex', description: 'lastIndex is captured and restored, which matters for sticky (/y) and global (/g) regexes whose exec/test positions mutate across calls.', kind: 'codec' },
    { id: 'codec-regexp-flags:property-escapes', name: 'Property escapes', description: 'Sources like \\p{Script=Greek} are preserved byte-exact through the source property (never via toString re-parsing) and flagged for diff visibility.', kind: 'codec' },
    { id: 'codec-regexp-flags:unicode-v-flag', name: 'Unicode v flag', description: 'The v (Sets) mode is classified explicitly; on engines without v support, decoding falls back to u mode before giving up to an opaque marker.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-regexp-flags',
      name: 'RegExp Flags Codec',
      detect(value: unknown): boolean {
        return value instanceof RegExp;
      },
      encode(value: unknown): unknown {
        const re = value as RegExp;
        const source = typeof re.source === 'string' ? re.source : '(?:)';
        const flags = typeof re.flags === 'string' ? re.flags : '';
        return {
          kind: 'regexp',
          source,
          flags,
          lastIndex: typeof re.lastIndex === 'number' ? re.lastIndex : 0,
          sticky: flags.includes('y'),
          global: flags.includes('g'),
          unicodeMode: flags.includes('v') ? 'v' : flags.includes('u') ? 'u' : null,
          propertyEscape: source.includes('\\p{') || source.includes('\\P{'),
          escapedSource: /[\/\n\r\u2028\u2029]/.test(source), // contains '/', line breaks
        };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; source?: unknown; flags?: unknown; lastIndex?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'regexp') {
          return { $unknownCodecPayload: data };
        }
        const source = typeof d.source === 'string' ? d.source : '(?:)';
        const flags = typeof d.flags === 'string' ? d.flags : '';
        let re: RegExp;
        try {
          re = new RegExp(source, flags);
        } catch {
          try {
            re = new RegExp(source, flags.replace('v', 'u')); // v-mode fallback for older engines
          } catch {
            return { $regexpOpaque: { source, flags } };
          }
        }
        if (typeof d.lastIndex === 'number' && d.lastIndex >= 0 && Number.isFinite(d.lastIndex)) {
          re.lastIndex = d.lastIndex;
        }
        return re;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
