import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-date-dst — daylight-saving and offset torture. Nonexistent wall times
 * (spring-forward gaps), ambiguous ones (fall-back folds, same local time
 * twice), quarter-hour zone offsets, and the POSIX sign inversion of the
 * Etc/GMT-* zones where UTC+14 lives at Etc/GMT-14 and Etc/GMT+14 is no zone
 * at all. UTC equivalents are hard data; epoch values are computed live.
 */

/** [zone, missing local time, UTC instant of the transition]. */
const GAPS: ReadonlyArray<readonly [string, string, string]> = [
  ['America/New_York', '2023-03-12T02:30:00', '2023-03-12T07:00:00Z'], // 02:00 EST jumps to 03:00 EDT
  ['Europe/Berlin', '2023-03-26T02:30:00', '2023-03-26T01:00:00Z'],     // 02:00 CET jumps to 03:00 CEST
  ['Australia/Sydney', '2023-10-01T02:30:00', '2023-09-30T16:00:00Z'],  // +10 AEST spring forward to +11 AEDT
  ['Pacific/Auckland', '2023-09-24T02:30:00', '2023-09-24T14:00:00Z'], // +12 NZST to +13 NZDT
];
/** [zone, duplicated local time, both UTC instants]. */
const FOLDS: ReadonlyArray<readonly [string, string, string[]]> = [
  ['America/New_York', '2023-11-05T01:30:00', ['2023-11-05T05:30:00Z', '2023-11-05T06:30:00Z']], // EDT then EST
  ['Europe/Berlin', '2023-10-29T02:30:00', ['2023-10-29T00:30:00Z', '2023-10-29T01:30:00Z']],     // CEST then CET
  ['Australia/Sydney', '2023-04-02T03:30:00', ['2023-04-01T16:30:00Z', '2023-04-01T17:30:00Z']],  // AEDT then AEST
];
/** [zone, offset minutes, offset text]. */
const ZONES: ReadonlyArray<readonly [string, number, string]> = [
  ['Asia/Kathmandu', 345, '+05:45'],
  ['Asia/Kolkata', 330, '+05:30'],
  ['Pacific/Chatham', 495, '+12:45'],
  ['Australia/Eucla', 525, '+08:45'],
  ['Pacific/Marquesas', -570, '-09:30'],
  ['Pacific/Kiritimati', 840, '+14:00'],
  ['Etc/GMT-14', 840, 'POSIX sign inversion: Etc/GMT-14 IS UTC+14'],
  ['Etc/GMT+12', -720, 'POSIX sign inversion: Etc/GMT+12 IS UTC-12'],
];

const gapsFoldsCorpus: Corpus = {
  id: 'fuzz-date-dst:gaps-folds',
  name: 'DST gaps and folds',
  category: 'date',
  description: 'Nonexistent local times (spring forward) and ambiguous ones (fall back) with both UTC instants and the transition boundary.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const [zone, local, boundary] = rng.pick(GAPS);
      const boundaryMs = Date.parse(boundary);
      return {
        zone,
        local,
        kind: 'nonexistent',
        boundaryUtc: boundary,
        boundaryEpochMs: boundaryMs,
        before: new Date(boundaryMs - 60000),
        after: new Date(boundaryMs + 60000),
      };
    }
    const [zone, local, candidates] = rng.pick(FOLDS);
    return {
      zone,
      local,
      kind: 'ambiguous',
      candidatesUtc: candidates,
      candidatesEpochMs: candidates.map((t) => Date.parse(t)),
      deltaMinutes: (Date.parse(candidates[1] as string) - Date.parse(candidates[0] as string)) / 60000,
    };
  },
};

const exoticZonesCorpus: Corpus = {
  id: 'fuzz-date-dst:exotic-zones',
  name: 'Exotic zone offsets',
  category: 'date',
  description: 'Quarter-hour and half-hour zones, Kiritimati UTC+14, the sign-inverted Etc/GMT naming, and the nonexistent Etc/GMT+14 label.',
  generate(rng: Rng): unknown {
    const [zone, minutes, text] = rng.pick(ZONES);
    if (rng.bool()) {
      const wall = `2023-06-15T12:00:00${text.startsWith('+') || text.startsWith('-') ? text : '+00:00'}`;
      return { zone, offsetMinutes: minutes, offsetText: text, iso: wall, epochMs: Date.parse(wall) };
    }
    // Etc/GMT+14 is not a zone: tzdb's Etc zones stop at +12 with inverted signs.
    return {
      zone: 'Etc/GMT+14',
      exists: false,
      note: 'POSIX sign inversion: UTC+14 lives at Etc/GMT-14 / Pacific/Kiritimati; Etc/GMT+14 is rejected by zone parsers',
    };
  },
};

const offsetParseCorpus: Corpus = {
  id: 'fuzz-date-dst:offset-parse',
  name: 'Offset parsing pairs',
  category: 'date',
  description: 'Same wall clock under different offsets: -04:00 vs +00:00 vs Z give different instants, and fall-back twins straddle the fold.',
  generate(rng: Rng): unknown {
    const h = String(rng.int(0, 23)).padStart(2, '0');
    const m = String(rng.int(0, 59)).padStart(2, '0');
    const off = rng.pick(['-04:00', '+00:00', 'Z', '-05:00', '+05:45'] as const);
    const iso = `2023-03-12T${h}:${m}:00${off}`;
    if (rng.bool()) {
      const alt = rng.pick(['-04:00', '+00:00', 'Z'] as const);
      const twin = `2023-03-12T${h}:${m}:00${alt}`;
      const isoMs = Date.parse(iso);
      const twinMs = Date.parse(twin);
      return { iso, twin, isoEpochMs: isoMs, twinEpochMs: twinMs, sameInstant: isoMs === twinMs };
    }
    if (rng.bool()) {
      // The two 01:30s of the New York fall-back, spelled with their real offsets.
      const edt = '2023-11-05T01:30:00-04:00';
      const est = '2023-11-05T01:30:00-05:00';
      return { edt, est, edtEpochMs: Date.parse(edt), estEpochMs: Date.parse(est), sameWallClock: true };
    }
    return { iso, epochMs: Date.parse(iso) };
  },
};

const m: Module = {
  id: 'fuzz-date-dst',
  name: 'DST / Zone Fuzzer',
  category: 'fuzz',
  description: 'Nonexistent and ambiguous DST local times, quarter-hour zone offsets, Etc/GMT sign inversion, and offset-vs-instant parsing pairs.',
  keywords: ['dst', 'timezone', 'date', 'offset', 'fuzz'],
  features: [
    { id: 'fuzz-date-dst:nonexistent-hour', name: 'Nonexistent hour', description: 'Spring-forward gap times with the transition boundary instant.', kind: 'corpus' },
    { id: 'fuzz-date-dst:ambiguous-hour', name: 'Ambiguous hour', description: 'Fall-back fold times carrying both valid UTC instants.', kind: 'corpus' },
    { id: 'fuzz-date-dst:exotic-offsets', name: 'Exotic offsets', description: '+05:45 Kathmandu, +12:45 Chatham, -09:30 Marquesas, and more quarter-hour zones.', kind: 'corpus' },
    { id: 'fuzz-date-dst:gmt-plus-14', name: 'Etc/GMT sign inversion', description: 'UTC+14 as Etc/GMT-14 / Kiritimati and the nonexistent Etc/GMT+14 label.', kind: 'corpus' },
    { id: 'fuzz-date-dst:case-stats', name: 'Fuzz case tally', description: 'Subscribes to fuzz:case and tallies fired/threw counts for this module\'s corpora into the store.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCorpus(gapsFoldsCorpus);
    ctx.registerCorpus(exoticZonesCorpus);
    ctx.registerCorpus(offsetParseCorpus);
    ctx.on('fuzz:case', (payload) => {
      try {
        const p = payload as { corpus?: string; ok?: boolean };
        if (typeof p.corpus !== 'string' || !p.corpus.startsWith('fuzz-date-dst:')) return;
        const stats = ctx.store.get<{ fired: number; threw: number }>('fuzz-date-dst:stats') ?? { fired: 0, threw: 0 };
        stats.fired++;
        if (p.ok === false) stats.threw++;
        ctx.store.set('fuzz-date-dst:stats', stats);
      } catch {
        // stats bookkeeping must never break the fuzz loop
      }
    });
  },
};

export default m;
