import type { Codec, Module } from '../../types.js';

/** Well-known symbols reachable as Symbol.<name>; guarded for engines lacking newer ones. */
const WELL_KNOWN: Array<[string, symbol]> = [];
for (const name of [
  'iterator', 'asyncIterator', 'hasInstance', 'isConcatSpreadable', 'species',
  'match', 'matchAll', 'replace', 'search', 'split', 'toPrimitive',
  'toStringTag', 'unscopables', 'dispose', 'asyncDispose',
]) {
  const sym = (Symbol as unknown as Record<string, unknown>)[name];
  if (typeof sym === 'symbol') WELL_KNOWN.push([name, sym]);
}

const m: Module = {
  id: 'codec-symbol-identity',
  name: 'Symbol Identity Codec',
  category: 'codecs',
  description: 'Distinguishes registry symbols (Symbol.for) from well-known symbols and anonymous/described unregistered ones, restoring exact identity where the language allows it.',
  keywords: ['symbol', 'registry', 'well-known', 'codec', 'serialization'],
  features: [
    { id: 'codec-symbol-identity:registry-symbols', name: 'Registry symbols', description: 'Symbol.for-created symbols encode as { key } and decode through Symbol.for(key), restoring the exact same symbol identity.', kind: 'codec' },
    { id: 'codec-symbol-identity:wellknown-symbols', name: 'Well-known symbols', description: 'Symbol.iterator and friends are matched by identity (not description) and revived as the same cross-realm well-known symbol.', kind: 'codec' },
    { id: 'codec-symbol-identity:anonymous-opaque', name: 'Anonymous opaque', description: 'Description-less symbols encode as an explicit opaque marker and decode to a fresh anonymous symbol — identity is honestly not recoverable.', kind: 'codec' },
    { id: 'codec-symbol-identity:description-preserve', name: 'Description preservation', description: 'Described but unregistered symbols keep their description verbatim, so symbolic labels survive replay even though identity becomes a new symbol.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-symbol-identity',
      name: 'Symbol Identity Codec',
      detect(value: unknown): boolean {
        return typeof value === 'symbol';
      },
      encode(value: unknown): unknown {
        const sym = value as symbol;
        const key = Symbol.keyFor(sym);
        if (key !== undefined) return { kind: 'registry', key };
        for (const [name, wellKnown] of WELL_KNOWN) {
          if (sym === wellKnown) return { kind: 'wellknown', symbol: name };
        }
        const description = sym.description;
        if (typeof description === 'string') {
          return { kind: 'described', description, note: 'unregistered symbol: fresh identity on revival' };
        }
        return { kind: 'anonymous', opaque: true };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; key?: unknown; symbol?: unknown; description?: unknown };
        if (d === null || typeof d !== 'object') return Symbol();
        if (d.kind === 'registry' && typeof d.key === 'string') return Symbol.for(d.key);
        if (d.kind === 'wellknown') {
          const hit = WELL_KNOWN.find(([name]) => name === d.symbol);
          if (hit) return hit[1];
          return Symbol();
        }
        if (d.kind === 'described' && typeof d.description === 'string') {
          return Symbol(d.description); // same label, new identity
        }
        return Symbol(); // anonymous: a fresh opaque symbol
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
