import type { Codec, Module } from '../../types.js';

/**
 * codec-temporal-lite — records Temporal date-time values (PlainDate,
 * PlainDateTime, PlainTime, PlainYearMonth, PlainMonthDay, Instant,
 * ZonedDateTime) via their canonical ISO string, calendar id, timezone id,
 * offset and the scalar ISO fields. When the Temporal global is present
 * (polyfill or future Node), decode revives the exact type via
 * Temporal.<Type>.from(iso); otherwise it returns a temporal-lite revival —
 * a structured object with getISOFields()/toString() that stays
 * duck-compatible and re-encodable.
 */
const TEMPORAL_TYPES: readonly string[] = [
  'PlainDate', 'PlainDateTime', 'PlainTime', 'PlainYearMonth', 'PlainMonthDay', 'Instant', 'ZonedDateTime',
];

type BoxedCtor = new (...args: unknown[]) => unknown;

interface TemporalLike {
  toString: () => string;
  getISOFields?: () => Record<string, unknown>;
}

function temporalGlobal(): Record<string, unknown> | undefined {
  const t = (globalThis as Record<string, unknown>).Temporal;
  return typeof t === 'object' && t !== null ? (t as Record<string, unknown>) : undefined;
}

function temporalTypeName(value: object): string | null {
  const T = temporalGlobal();
  if (T !== undefined) {
    for (const name of TEMPORAL_TYPES) {
      const ctor = T[name];
      if (typeof ctor === 'function' && value instanceof (ctor as BoxedCtor)) return name;
    }
  }
  return null;
}

/** '+05:30' -> 19800; returns null for absent/odd offsets. */
function parseOffsetSeconds(offset: unknown): number | null {
  if (typeof offset !== 'string') return null;
  const match = /^[+-](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(offset);
  if (match === null) return null;
  const sign = match[0][0] === '-' ? -1 : 1;
  const h = Number(match[1]);
  const min = Number(match[2]);
  const sec = match[3] === undefined ? 0 : Number(match[3]);
  return sign * (h * 3600 + min * 60 + sec);
}

const m: Module = {
  id: 'codec-temporal-lite',
  name: 'Temporal-lite Codec',
  category: 'codecs',
  description: 'Records Temporal date-times losslessly — canonical ISO string, calendar, timezone, offset (string plus parsed seconds) and scalar ISO fields — reviving via Temporal.from when available and a structured temporal-lite object otherwise.',
  keywords: ['temporal', 'date-time', 'offset', 'calendar', 'zoned', 'codec', 'serialization'],
  features: [
    { id: 'codec-temporal-lite:iso-roundtrip', name: 'ISO round-trip', description: 'The canonical toString() ISO string is recorded and used for revival via Temporal.<Type>.from(iso), so the exact instant and calendar fields survive.', kind: 'codec' },
    { id: 'codec-temporal-lite:offset-seconds', name: 'Offset seconds', description: 'Zoned offsets are captured twice — the raw offset string (e.g. +05:30) and the parsed offsetSeconds (19800) — so diffs can compare either form without re-parsing.', kind: 'codec' },
    { id: 'codec-temporal-lite:calendar-plain', name: 'Calendar plain', description: 'Plain date-times record their calendar id (iso8601 recorded explicitly, not silently defaulted) plus the scalar getISOFields() view for direct field diffs.', kind: 'codec' },
    { id: 'codec-temporal-lite:zoned-revive', name: 'Zoned revive', description: 'ZonedDateTime values keep timezone and offset; decode revives them through Temporal.ZonedDateTime.from when Temporal exists, else a temporal-lite object with getISOFields()/toString() duck-compatibility.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-temporal-lite',
      name: 'Temporal-lite Codec',
      detect(value: unknown): boolean {
        if (typeof value !== 'object' || value === null) return false;
        if (temporalTypeName(value) !== null) return true;
        // duck-type: getISOFields() is Temporal's signature accessor — covers
        // both real Temporal instances and this codec's own temporal-lite revivals
        const v = value as { getISOFields?: unknown; toString?: unknown };
        return typeof v.getISOFields === 'function' && typeof v.toString === 'function';
      },
      encode(value: unknown): unknown {
        const v = value as TemporalLike;
        const type = temporalTypeName(value as object) ?? 'Temporal-like';
        let iso = '';
        try {
          iso = String(v.toString());
        } catch {
          iso = ''; // subclassed instances can trap toString
        }
        let fields: Record<string, unknown> = {};
        try {
          fields = typeof v.getISOFields === 'function' ? { ...(v.getISOFields() as Record<string, unknown>) } : {};
        } catch {
          fields = {};
        }
        const calendarField = fields['calendar'];
        const calendar =
          typeof calendarField === 'string' ? calendarField
            : typeof (calendarField as { id?: unknown } | undefined)?.id === 'string' ? String((calendarField as { id: string }).id)
              : 'iso8601';
        const timeZoneField = fields['timeZone'];
        const timeZone =
          typeof (timeZoneField as { id?: unknown } | undefined)?.id === 'string' ? String((timeZoneField as { id: string }).id)
            : typeof timeZoneField === 'string' ? timeZoneField
              : null;
        const offset = typeof fields['offset'] === 'string' ? (fields['offset'] as string) : null;
        const plainFields: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(fields)) {
          if (val === null || typeof val !== 'object') plainFields[key] = val;
        }
        return {
          kind: 'temporal-lite',
          type,
          iso,
          calendar,
          timeZone,
          offset,
          offsetSeconds: parseOffsetSeconds(offset),
          fields: plainFields,
          note: 'epoch offsets and fields are captured from getISOFields(); identity of calendar/timeZone objects is not serializable',
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as {
          kind?: string; type?: unknown; iso?: unknown; calendar?: unknown; timeZone?: unknown;
          offset?: unknown; fields?: unknown;
        };
        if (d === null || typeof d !== 'object' || d.kind !== 'temporal-lite') {
          return { $unknownCodecPayload: data };
        }
        const type = typeof d.type === 'string' ? d.type : 'Temporal-like';
        const iso = typeof d.iso === 'string' ? d.iso : '';
        const calendar = typeof d.calendar === 'string' ? d.calendar : 'iso8601';
        const timeZone = typeof d.timeZone === 'string' ? d.timeZone : null;
        const offset = typeof d.offset === 'string' ? d.offset : null;
        const fields = (d.fields && typeof d.fields === 'object' ? { ...(d.fields as Record<string, unknown>) } : {}) as Record<string, unknown>;
        const T = temporalGlobal();
        if (T !== undefined && iso !== '') {
          const ctor = T[type];
          const from = (ctor as Record<string, unknown> | undefined)?.['from'];
          if (typeof from === 'function') {
            try {
              return (from as (iso: string) => unknown).call(ctor, iso);
            } catch {
              // fall through to the temporal-lite revival below
            }
          }
        }
        const epochMs = Date.parse(iso.replace(/\[[^\]]*\]$/, ''));
        const revival: TemporalLike & Record<string, unknown> = {
          kind: 'temporal-lite-revival',
          type,
          iso,
          calendar,
          timeZone,
          offset,
          offsetSeconds: parseOffsetSeconds(offset),
          fields,
          epochMs: Number.isFinite(epochMs) ? epochMs : null,
          note: 'Temporal global unavailable at decode time; revived as a structured temporal-lite object',
          toString(): string {
            return iso;
          },
          getISOFields(): Record<string, unknown> {
            return { ...fields, calendar, ...(timeZone !== null ? { timeZone } : {}), ...(offset !== null ? { offset } : {}) };
          },
        };
        void decodeValue;
        return revival;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
