import type { Codec, Module } from '../../types.js';

/** Inclusive Date range endpoints in ms (±8.64e15). */
const MAX_TIME = 8.64e15;

const m: Module = {
  id: 'codec-date-exotic',
  name: 'Exotic Date Codec',
  category: 'codecs',
  description: 'Records Date values by exact millisecond timestamp, including invalid dates, negative years, negative epochs, and both ends of the ECMAScript date range.',
  keywords: ['date', 'invalid', 'extended-year', 'codec', 'serialization'],
  features: [
    { id: 'codec-date-exotic:invalid-dates', name: 'Invalid dates', description: 'NaN-time dates encode as { iso: "invalid" } and revive as new Date(NaN) so Invalid Date survives replay verbatim.', kind: 'codec' },
    { id: 'codec-date-exotic:year-boundaries', name: 'Year boundaries', description: 'Both range endpoints (year 275760 and year -271821) are flagged with atMax/atMin markers while toISOString extended-year forms are kept for human diffs.', kind: 'codec' },
    { id: 'codec-date-exotic:epoch-negatives', name: 'Negative epochs', description: 'Pre-1970 timestamps (negative getTime values, BCE years) round-trip through the raw time value rather than a lossy ISO string.', kind: 'codec' },
    { id: 'codec-date-exotic:ms-precision', name: 'Millisecond precision', description: 'The exact integer millisecond count is captured via getTime(), preserving sub-second precision that short ISO forms would drop.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-date-exotic',
      name: 'Exotic Date Codec',
      detect(value: unknown): boolean {
        return value instanceof Date;
      },
      encode(value: unknown): unknown {
        const date = value as Date;
        const time = date.getTime();
        if (Number.isNaN(time)) {
          return { kind: 'date', invalid: true, iso: 'invalid' };
        }
        let iso: string | null = null;
        try {
          iso = date.toISOString(); // throws RangeError for out-of-range values on some engines
        } catch {
          iso = null;
        }
        return {
          kind: 'date',
          time,
          iso,
          year: date.getUTCFullYear(),
          atMax: time === MAX_TIME,
          atMin: time === -MAX_TIME,
          negativeEpoch: time < 0,
        };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; time?: unknown; invalid?: boolean; iso?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'date') {
          return { $unknownCodecPayload: data };
        }
        if (d.invalid === true) return new Date(NaN);
        if (typeof d.time === 'number') return new Date(d.time);
        if (typeof d.iso === 'string' && d.iso !== 'invalid') return new Date(d.iso);
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
