import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-date-leap — calendar-edge torture. Gregorian leap rules (1900 vs 2000
 * vs 2024), ISO 8601's missing year 0 and negative expanded years, the 9999 →
 * 10000 rollover, epoch ±1ms, the 275760-09-13 ceiling one millisecond past
 * which Dates go Invalid, and out-of-range components that roll instead of
 * throwing. All resolved values are computed from the live Date implementation.
 */

const YEARS = [1600, 1900, 1996, 2000, 2023, 2024, 2100, 2400] as const;

function isGregorianLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

const leapCorpus: Corpus = {
  id: 'fuzz-date-leap:leap-days',
  name: 'Leap-day validity',
  category: 'date',
  description: 'Feb 29 across leap, century-non-leap, and div-400-leap years — invalid requests silently roll to Mar 1.',
  generate(rng: Rng): unknown {
    const year = rng.pick(YEARS);
    const d = new Date(Date.UTC(year, 1, 29, rng.int(0, 23), rng.int(0, 59)));
    const landsOnFeb29 = d.getUTCMonth() === 1 && d.getUTCDate() === 29;
    return {
      year,
      isLeap: isGregorianLeap(year),
      requested: `${year}-02-29`,
      resolved: d.toISOString().slice(0, 10),
      landsOnFeb29,
      rolledTo: d.toISOString().slice(0, 10) === `${year}-03-01`,
      // Mar 1: the day a rejected Feb 29 rolls into, indistinguishable from a legit Mar 1.
      adjacent: new Date(Date.UTC(year, 2, 1)).toISOString().slice(0, 10),
    };
  },
};

const yearZeroCorpus: Corpus = {
  id: 'fuzz-date-leap:year-zero',
  name: 'Year zero and rollover',
  category: 'date',
  description: 'ISO spellings around the missing year 0, negative expanded years, and the 9999 → 10000 expanded-year switch.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Expanded-year spellings parsers disagree on: 0000, -000001, +001234.
      const iso = rng.pick(['0000-01-01', '-000001-01-01', '+001234-01-01', '-000100-06-15', '+000000-01-01'] as const);
      const ms = Date.parse(iso);
      return { iso, epochMs: ms, parses: !Number.isNaN(ms) };
    }
    if (mode === 1) {
      // JS years: 0 means 1 BCE, -1 means 2 BCE — there is no year zero in the proleptic calendar.
      const y = rng.pick([0, -1, 1, -44, 99]);
      const d = new Date(0);
      d.setUTCFullYear(y, 0, 1);
      return {
        jsYear: y,
        iso: d.toISOString(),
        yearField: d.getUTCFullYear(),
        twoDigitRemapRisk: y >= 0 && y <= 99,
      };
    }
    // 9999 ceiling rollover: toISOString switches to signed 6-digit expanded years past 9999.
    const d = new Date(Date.UTC(9999, 11, 31, 23, 59, 59, rng.int(0, 999)));
    const next = new Date(d.getTime() + rng.int(1, 1000));
    return {
      before: d.toISOString(),
      after: next.toISOString(),
      afterYear: next.getUTCFullYear(),
      reparses: !Number.isNaN(Date.parse(next.toISOString())),
    };
  },
};

const rolloverEpochCorpus: Corpus = {
  id: 'fuzz-date-leap:rollover-epoch',
  name: 'Component rollover and epoch edges',
  category: 'date',
  description: 'Month 13, day 0/32, hour 25, minute 61, second 60 rolling to real dates; epoch ±1ms; and the +1ms Invalid Date cliff.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Out-of-range components roll instead of throwing.
      const month = rng.pick([13, 14, -1, 19, -13] as const);
      const day = rng.pick([0, 32, 31, 29] as const);
      const hour = rng.pick([24, 25, -1] as const);
      const minute = rng.pick([60, 61, -1] as const);
      const second = rng.pick([60, -1, 59] as const);
      const d = new Date(Date.UTC(2023, month, day, hour, minute, second));
      return {
        requested: { month, day, hour, minute, second },
        resolved: d.toISOString(),
        valid: !Number.isNaN(d.getTime()),
      };
    }
    if (mode === 1) {
      // Epoch ±1ms: 1970-01-01T00:00:00.000Z and its immediate neighbors.
      const ms = rng.pick([0, 1, -1, 1000, -1000, 86400000]);
      const d = new Date(ms);
      return { ms, iso: d.toISOString(), utcDay: d.getUTCDate(), utcYear: d.getUTCFullYear() };
    }
    // The ceiling: 8640000000000000 is 275760-09-13; +1ms is the Invalid Date cliff.
    const max = 8640000000000000;
    const ms = rng.pick([max, max - 1, max + 1, -max, -max - 1]);
    const d = new Date(ms);
    return { ms, invalid: Number.isNaN(d.getTime()), stringified: String(d) };
  },
};

const m: Module = {
  id: 'fuzz-date-leap',
  name: 'Leap / Calendar Fuzzer',
  category: 'fuzz',
  description: 'Leap-day validity across century rules, the missing year zero, 10000-year rollover, epoch edges, and rolling out-of-range components.',
  keywords: ['leap', 'calendar', 'epoch', 'iso', 'fuzz'],
  features: [
    { id: 'fuzz-date-leap:leap-days', name: 'Leap days', description: 'Feb 29 across leap rules with the silent Mar 1 roll resolved live.', kind: 'corpus' },
    { id: 'fuzz-date-leap:no-year-zero', name: 'No year zero', description: 'ISO 0000 / -000001 spellings and JS year 0 = 1 BCE semantics.', kind: 'corpus' },
    { id: 'fuzz-date-leap:epoch-edges', name: 'Epoch edges', description: 'Epoch ±1ms, ±1 day, and the 275760 ceiling one millisecond from Invalid.', kind: 'corpus' },
    { id: 'fuzz-date-leap:month-rollover', name: 'Month rollover', description: 'Month 13, day 0/32, hour 25, minute 61, second 60 rolling to real dates.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(leapCorpus);
    ctx.registerCorpus(yearZeroCorpus);
    ctx.registerCorpus(rolloverEpochCorpus);
  },
};

export default m;
