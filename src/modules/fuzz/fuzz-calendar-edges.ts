import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-calendar-edges — calendrical adversarial dates. Leap-day and
 * century rules, month-end overflow, ISO week numbering at year seams
 * (where the week-year differs from the calendar year), the negative
 * pre-1970 epoch, the two-digit-year 1900 trap, and out-of-range
 * timestamps. Every case computes its ground truth with the real Date
 * UTC API at generation time, so ports can be replayed against the
 * exact values a correct implementation must produce.
 */

function isoWeek(d: Date): { isoYear: number; week: number } {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7) + 3); // Thursday of this week
  const firstThursday = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round((t.getTime() - firstThursday.getTime()) / (7 * 86_400_000));
  return { isoYear: t.getUTCFullYear(), week };
}

const isLeap = (y: number): boolean => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

/** Does (y, m, d) survive Date.UTC without rolling over into another month? */
function survives(y: number, m: number, d: number): boolean {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.getUTCMonth() === m && dt.getUTCFullYear() === y && dt.getUTCDate() === d;
}

const CENTURIES: readonly number[] = [1900, 2000, 2100, 2400];
const MONTH_ENDS: readonly number[] = [28, 29, 30, 31, 32, 0];

const datesCorpus: Corpus = {
  id: 'fuzz-calendar-edges:dates',
  name: 'Leap, month-end, ISO-week edges',
  category: 'calendar',
  description: 'Leap days with century rules, month-end overflow (including day 0 and 32), and year-seam dates whose ISO week belongs to a neighbouring year.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const year = rng.bool() ? rng.pick(CENTURIES) : rng.int(1970, 2077);
      const day = rng.pick([28, 29, 30]);
      const valid = survives(year, 1, day);
      return {
        kind: 'leap-day', year, month: 1, day, valid,
        isLeapYear: isLeap(year),
        rollover: valid ? null : new Date(Date.UTC(year, 1, day)).toISOString().slice(0, 10),
        note: `${year} is ${isLeap(year) ? '' : 'not '}a leap year — Feb ${day} must ${valid ? 'exist' : 'roll into March'}`,
      };
    }
    if (mode === 1) {
      const year = rng.int(1998, 2035);
      const month = rng.int(0, 13); // 0 and 13 themselves are seams
      const day = rng.pick(MONTH_ENDS);
      const dt = new Date(Date.UTC(year, month, day));
      const rollover = dt.getUTCMonth() !== month ? dt.toISOString().slice(0, 10) : null;
      return {
        kind: 'month-end', year, month, day,
        expectedIso: dt.toISOString().slice(0, 10),
        actualMonthIndex: dt.getUTCMonth(),
        rollover,
        monthIndexIsZeroBased: true,
        note: rollover === null
          ? `${year}-${month + 1}-${day} is in-month for month index ${month}`
          : `day ${day} in month index ${month} rolls to ${rollover} — overflow is a silent data corruption, not an error`,
      };
    }
    const year = rng.int(2018, 2031);
    const day = rng.pick([1, 2, 3, 28, 29, 30, 31]);
    const month = day > 28 ? 11 : 0; // seams: early January or late December
    const dt = new Date(Date.UTC(year, month, day));
    const { isoYear, week } = isoWeek(dt);
    const split = isoYear !== year;
    return {
      kind: 'iso-week', iso: dt.toISOString().slice(0, 10),
      calendarYear: year, weekday: dt.getUTCDay(),
      isoYear, isoWeek: week,
      weekYearSplits: split,
      note: split
        ? `${dt.toISOString().slice(0, 10)} is week ${week} of ISO year ${isoYear}, not ${year} — week-of-year must be split from getUTCFullYear`
        : `${dt.toISOString().slice(0, 10)} is week ${week} of ${isoYear} — no seam`,
    };
  },
};

const epochCorpus: Corpus = {
  id: 'fuzz-calendar-edges:epoch',
  name: 'Negative epoch and year traps',
  category: 'calendar',
  description: 'Pre-1970 negative timestamps, the two-digit-year 1900 trap, and out-of-range millisecond values that must produce Invalid Date.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const ms = -rng.int(1, 2_000_000_000_000); // up to ~1970 minus 63 years
      const dt = new Date(ms);
      return {
        kind: 'negative-epoch', ms,
        iso: dt.toISOString(),
        dayOfWeek: dt.getUTCDay(),
        epochSeconds: Math.floor(ms / 1000),
        note: 'timestamps before 1970-01-01 are negative — floor division and getUTC* must agree with the ISO rendering',
      };
    }
    if (mode === 1) {
      const yy = rng.int(0, 99);
      const dt = new Date(Date.UTC(yy, 0, 1));
      return {
        kind: 'two-digit-year', yy,
        interpretedYear: dt.getUTCFullYear(),
        iso: dt.toISOString().slice(0, 10),
        note: `Date.UTC(${yy}, 0, 1) means year ${dt.getUTCFullYear()}, not ${yy} — the 1900 trap`,
      };
    }
    const over = rng.bool() ? 8.64e15 + 1 : -8.64e15 - 1;
    const dt = new Date(over);
    let iso: string;
    try {
      iso = dt.toISOString();
    } catch {
      iso = 'throws RangeError';
    }
    return {
      kind: 'out-of-range', ms: over,
      isNaN: Number.isNaN(dt.getTime()),
      iso,
      note: 'outside ±8.64e15 ms the Date must become Invalid Date — toISOString throws RangeError on it',
    };
  },
};

const m: Module = {
  id: 'fuzz-calendar-edges',
  name: 'Calendar Edges Fuzzer',
  category: 'fuzz',
  description: 'Adversarial calendar dates — leap centuries, month-end overflow, ISO week seams, negative epochs, and the two-digit-year trap — each carrying Date-computed ground truth.',
  keywords: ['calendar', 'leap', 'iso-week', 'epoch', 'date', 'fuzz'],
  features: [
    { id: 'fuzz-calendar-edges:leap-days', name: 'Leap days', description: 'Feb 28/29/30 across 1900/2000/2100/2400 with the 4-100-400 rule and expected rollover dates.', kind: 'corpus' },
    { id: 'fuzz-calendar-edges:month-ends', name: 'Month ends', description: 'Day 0/28/29/30/31/32 at every month index seam with the rollover date a silent port would corrupt.', kind: 'corpus' },
    { id: 'fuzz-calendar-edges:iso-weeks', name: 'ISO week seams', description: 'Year-boundary dates whose ISO week-year differs from the calendar year, with computed week numbers.', kind: 'corpus' },
    { id: 'fuzz-calendar-edges:epoch-negative', name: 'Negative epoch', description: 'Pre-1970 negative millisecond timestamps, the two-digit-year 1900 trap, and out-of-range Invalid Dates.', kind: 'corpus' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(datesCorpus);
      ctx.registerCorpus(epochCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-calendar-edges: registration skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
