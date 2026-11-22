import type { Codec, Module } from '../../types.js';

function read<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback; // exotic subclassed locales can trap any getter
  }
}

const m: Module = {
  id: 'codec-intl-locale',
  name: 'Intl.Locale Codec',
  category: 'codecs',
  description: 'Records Intl.Locale tags with their language/script/region subtags and unicode extension keys (calendar, hourCycle, numeric, caseFirst), reviving via the canonical tag.',
  keywords: ['intl', 'locale', 'bcp47', 'codec', 'serialization'],
  features: [
    { id: 'codec-intl-locale:locale-roundtrip', name: 'Locale round-trip', description: 'new Intl.Locale(tag) reconstruction from the recorded canonical toString() keeps language, script, and region subtag-cased correctly.', kind: 'codec' },
    { id: 'codec-intl-locale:unicode-ext', name: 'Unicode extension keys', description: 'Extension subtags (u-ca-…, u-hc-…, u-kn) survive through the recorded tag string and are also broken out as explicit fields for diff visibility.', kind: 'codec' },
    { id: 'codec-intl-locale:calendar-hourcycle', name: 'Calendar and hour cycle', description: 'calendar and hourCycle values are captured as standalone fields so order-insensitive diffs can compare them without re-parsing the tag.', kind: 'codec' },
    { id: 'codec-intl-locale:casefold-fallback', name: 'Casefold fallback', description: 'If a recorded tag fails to parse (hand-edited data), decoding retries with a lowercased tag before giving up to an opaque marker.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-intl-locale',
      name: 'Intl.Locale Codec',
      detect(value: unknown): boolean {
        return typeof Intl !== 'undefined' && typeof Intl.Locale === 'function' && value instanceof Intl.Locale;
      },
      encode(value: unknown): unknown {
        const loc = value as Intl.Locale;
        return {
          kind: 'intl-locale',
          tag: read(() => loc.toString(), 'und'),
          baseName: read(() => loc.baseName, undefined),
          language: read(() => loc.language, undefined),
          script: read(() => loc.script, undefined),
          region: read(() => loc.region, undefined),
          calendar: read(() => loc.calendar, undefined),
          hourCycle: read(() => loc.hourCycle, undefined),
          numeric: read(() => loc.numeric, undefined),
          caseFirst: read(() => loc.caseFirst, undefined),
        };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; tag?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'intl-locale') {
          return { $unknownCodecPayload: data };
        }
        const tag = typeof d.tag === 'string' && d.tag.length > 0 ? d.tag : 'und';
        if (typeof Intl === 'undefined' || typeof Intl.Locale !== 'function') {
          return { $intlLocaleOpaque: tag };
        }
        try {
          return new Intl.Locale(tag);
        } catch {
          // malformed (possibly hand-edited) tag: retry with a casefolded variant
          try {
            return new Intl.Locale(tag.toLowerCase());
          } catch {
            return { $intlLocaleOpaque: tag, reason: 'unparseable BCP-47 tag' };
          }
        }
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
