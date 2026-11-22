import type { Codec, Module } from '../../types.js';

/** URL / URLSearchParams lossless codec — the reference module. Read it, copy the pattern, ship yours. */
const m: Module = {
  id: 'codec-url',
  name: 'URL Codec',
  category: 'codecs',
  description: 'Records URL and URLSearchParams values losslessly, preserving query ordering, empty params, and encoded characters.',
  keywords: ['url', 'urlsearchparams', 'codec', 'serialization'],
  features: [
    { id: 'codec-url:roundtrip', name: 'URL round-trip', description: 'Encodes and decodes URL objects with href, search-params order, hash, and credentials intact.', kind: 'codec' },
    { id: 'codec-url:query-order', name: 'Query order preservation', description: 'URLSearchParams multi-value keys keep insertion order, including empty-value params like ?a=&b=1&a=2.', kind: 'codec' },
    { id: 'codec-url:punycode-domains', name: 'Punycode domains', description: 'Internationalized domains survive via serialized href (punycode ASCII form is canonical).', kind: 'codec' },
    { id: 'codec-url:nonstandard-ports', name: 'Non-standard ports', description: 'Explicit ports, empty ports (:), and default-port elision are preserved exactly.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-url',
      name: 'URL Codec',
      detect(value: unknown): boolean {
        return value instanceof URL || value instanceof URLSearchParams;
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        if (value instanceof URLSearchParams) {
          const pairs: Array<[string, string]> = [];
          for (const [k, v] of value) pairs.push([k, v]);
          return { kind: 'params', pairs };
        }
        const url = value as URL;
        return {
          kind: 'url',
          href: url.href,
          searchParams: encodeValue(url.searchParams),
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; href?: string; pairs?: Array<[string, string]>; searchParams?: unknown };
        if (d?.kind === 'params') {
          return new URLSearchParams((d.pairs ?? []).map(([k, v]) => [String(k), String(v)] as [string, string]));
        }
        if (d?.kind === 'url' && typeof d.href === 'string') {
          return new URL(d.href);
        }
        void decodeValue;
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
