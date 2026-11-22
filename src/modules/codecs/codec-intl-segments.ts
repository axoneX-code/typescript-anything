import type { Codec, Module } from '../../types.js';

/**
 * codec-intl-segments — records Intl.Segmenter results: Segmenter instances,
 * Segments objects (the iterable result of segment()), and individual
 * SegmentData items. The full (segment, index) sequence is captured together
 * with the joined string; granularity is not exposed by Segments/SegmentData
 * in Node, so decode recovers it by re-segmenting the input with each
 * candidate (grapheme/word/sentence) and matching the recorded boundaries
 * exactly — proof, not guesses.
 */
const MAX_SEGMENTS = 4096;
const GRANULARITIES: readonly string[] = ['grapheme', 'word', 'sentence'];

interface SegmenterLike {
  segment(input: string): unknown;
  resolvedOptions(): { locale?: unknown; granularity?: unknown };
}

interface SegmentDataShape {
  segment?: unknown;
  index?: unknown;
  input?: unknown;
}

type SegmenterCtor = new (locale?: string, opts?: { granularity?: string }) => SegmenterLike;

function segmenterCtor(): SegmenterCtor | undefined {
  const ctor = (Intl as unknown as Record<string, unknown>).Segmenter;
  return typeof ctor === 'function' ? (ctor as SegmenterCtor) : undefined;
}

/** Collect the live (segment, index) list under one granularity candidate. */
function liveSegments(input: string, granularity: string, limit: number): Array<{ segment: string; index: number }> | null {
  const Ctor = segmenterCtor();
  if (Ctor === undefined) return null;
  const iterable = new Ctor(undefined, { granularity }).segment(input) as Iterable<SegmentDataShape>;
  const out: Array<{ segment: string; index: number }> = [];
  for (const item of iterable) {
    out.push({ segment: String(item.segment), index: Number(item.index) });
    if (out.length > limit) return null; // candidate diverges from the recorded length
  }
  return out;
}

function sameBoundaries(a: Array<{ segment: string; index: number }> | null, b: Array<{ segment: string; index: number }>): boolean {
  if (a === null || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].segment !== b[i].segment || a[i].index !== b[i].index) return false;
  }
  return true;
}

function matchGranularity(input: string, recorded: Array<{ segment: string; index: number }>): string | null {
  for (const granularity of GRANULARITIES) {
    if (sameBoundaries(liveSegments(input, granularity, recorded.length), recorded)) return granularity;
  }
  return null;
}

const m: Module = {
  id: 'codec-intl-segments',
  name: 'Intl Segments Codec',
  category: 'codecs',
  description: 'Records Intl.Segmenter results losslessly — Segmenter instances, Segments sequences, and SegmentData items — with the joined string as a drift check and granularity recovered by exact re-segmentation matching on decode.',
  keywords: ['intl', 'segmenter', 'segments', 'grapheme', 'granularity', 'codec', 'serialization'],
  features: [
    { id: 'codec-intl-segments:segment-list', name: 'Segment list', description: 'The full bounded (segment, index) sequence is captured with count and truncation flag; Segmenter instances record locale and resolved granularity from resolvedOptions().', kind: 'codec' },
    { id: 'codec-intl-segments:grapheme-join', name: 'Grapheme join', description: 'The joined string (concatenation of all segments) is recorded beside input, so dropped or reordered grapheme clusters break the visible join === input invariant.', kind: 'codec' },
    { id: 'codec-intl-segments:granularity-recover', name: 'Granularity recovery', description: 'Granularity is not exposed by Segments/SegmentData in Node; decode re-segments the input with grapheme/word/sentence candidates and accepts only an exact boundary match.', kind: 'codec' },
    { id: 'codec-intl-segments:live-resegment', name: 'Live re-segmentation', description: 'Decode revives a live Segments object (and the exact SegmentData item by index) by re-running Intl.Segmenter; unmatched shapes fall back to a plain replay record with an explicit note.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-intl-segments',
      name: 'Intl Segments Codec',
      detect(value: unknown): boolean {
        if (typeof value !== 'object' || value === null) return false;
        const Ctor = segmenterCtor();
        if (Ctor !== undefined && value instanceof Ctor) return true;
        const seg = value as { containing?: unknown; [Symbol.iterator]?: unknown };
        if (typeof seg.containing === 'function' && typeof seg[Symbol.iterator] === 'function') return true;
        const item = value as SegmentDataShape;
        return typeof item.segment === 'string' && typeof item.index === 'number' && typeof item.input === 'string';
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const Ctor = segmenterCtor();
        if (Ctor !== undefined && value instanceof Ctor) {
          const segmenter = value as SegmenterLike;
          let locale = '';
          let granularity = 'grapheme';
          try {
            const opts = segmenter.resolvedOptions();
            locale = String(opts.locale ?? '');
            granularity = String(opts.granularity ?? 'grapheme');
          } catch {
            // subclassed segmenters can trap resolvedOptions
          }
          return { kind: 'segmenter', locale, granularity };
        }
        const asIterable = value as { [Symbol.iterator]?: unknown; containing?: unknown };
        if (typeof asIterable.containing === 'function' && typeof asIterable[Symbol.iterator] === 'function') {
          const segments: Array<{ segment: string; index: number }> = [];
          let input = '';
          let truncated = false;
          try {
            for (const item of value as Iterable<SegmentDataShape>) {
              if (segments.length >= MAX_SEGMENTS) { truncated = true; break; }
              segments.push({ segment: String(item.segment), index: Number(item.index) });
              if (typeof item.input === 'string') input = item.input;
            }
          } catch {
            // broken iteration: record what was collected
          }
          return {
            kind: 'segments', input, count: segments.length, truncated, segments,
            joined: segments.map((s) => s.segment).join(''), granularity: null,
            note: 'granularity is not observable from a Segments value; decode recovers it by exact re-segmentation match',
          };
        }
        const item = value as SegmentDataShape & { input: string; segment: string; index: number };
        return { kind: 'segment-data', segment: item.segment, index: item.index, input: item.input, granularity: null };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as Record<string, unknown>;
        if (d === null || typeof d !== 'object') return { $unknownCodecPayload: data };
        const Ctor = segmenterCtor();
        if (d['kind'] === 'segmenter') {
          if (Ctor === undefined) return { $intlSegmenterOpaque: { locale: d['locale'], granularity: d['granularity'] } };
          try {
            return new Ctor(typeof d['locale'] === 'string' && d['locale'] ? d['locale'] : undefined, {
              granularity: typeof d['granularity'] === 'string' ? d['granularity'] : 'grapheme',
            });
          } catch {
            return { $intlSegmenterOpaque: { locale: d['locale'], granularity: d['granularity'] } };
          }
        }
        if (d['kind'] === 'segments') {
          const input = typeof d['input'] === 'string' ? d['input'] : null;
          const recorded = (Array.isArray(d['segments']) ? d['segments'] : []).map((s) => {
            const r = s as { segment?: unknown; index?: unknown };
            return { segment: String(r.segment), index: Number(r.index) };
          });
          if (Ctor !== undefined && input !== null && d['truncated'] !== true) {
            const matched = matchGranularity(input, recorded);
            if (matched !== null) {
              try {
                return new Ctor(undefined, { granularity: matched }).segment(input);
              } catch {
                // fall through to the plain replay record
              }
            }
          }
          void decodeValue;
          return {
            kind: 'segments-replay', input, granularity: null, segments: recorded,
            joined: typeof d['joined'] === 'string' ? d['joined'] : recorded.map((s) => s.segment).join(''),
            note: 'no live re-segmentation matched the recorded boundaries (locale drift or hand-edited data); segments replay as a plain record',
          };
        }
        if (d['kind'] === 'segment-data') {
          const input = typeof d['input'] === 'string' ? d['input'] : null;
          const index = Number(d['index']);
          const segment = String(d['segment']);
          if (Ctor !== undefined && input !== null) {
            for (const granularity of GRANULARITIES) {
              try {
                for (const item of new Ctor(undefined, { granularity }).segment(input) as Iterable<SegmentDataShape>) {
                  if (Number(item.index) === index && String(item.segment) === segment) return item;
                }
              } catch {
                // try the next granularity candidate
              }
            }
          }
          return { kind: 'segment-data-replay', segment, index, input, granularity: null };
        }
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
