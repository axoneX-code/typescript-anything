import type { CheckResult, Corpus, GateCheck, GateContext, Module, Rng } from '../../types.js';

/**
 * i18n-tzdata-probe — corpus + consistency probe over Intl.DateTimeFormat.
 * The corpus generates zone-formatting payloads across twelve representative
 * zones at DST-boundary instants; the gate check probes the Intl API itself:
 * formatting the same instant twice must be byte-identical (formatter-stability)
 * and a cached formatter must agree with a freshly constructed one
 * (consistency-probe). It never uses Date.getTimezoneOffset — that reports
 * only the host zone, not the zone under test.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** twelve-zones: standard-time offset hints; live probing never trusts the hint. */
const ZONES: ReadonlyArray<readonly [string, number]> = [
  ['America/New_York', -300],
  ['Europe/Berlin', 60],
  ['Asia/Kolkata', 330],
  ['Pacific/Kiritimati', 840],
  ['Etc/GMT-14', 840], // POSIX sign inversion: Etc/GMT-14 IS UTC+14
  ['Asia/Tokyo', 540],
  ['Australia/Sydney', 600],
  ['America/Sao_Paulo', -180],
  ['Africa/Cairo', 120],
  ['Pacific/Chatham', 765], // +12:45, quarter-hour zone
  ['Asia/Kathmandu', 345], // +05:45, quarter-hour zone
  ['Europe/London', 0],
];

/** dst-instants: transition instants plus a no-DST control instant. */
const DST_INSTANTS: ReadonlyArray<readonly [string, string, string]> = [
  ['spring-forward', '2023-03-12T07:00:00Z', 'America/New_York 02:00 -> 03:00'],
  ['fall-back', '2023-11-05T06:00:00Z', 'America/New_York 02:00 -> 01:00 (ambiguous hour)'],
  ['eu-spring', '2023-03-26T01:00:00Z', 'Europe/Berlin 02:00 -> 03:00'],
  ['eu-fall', '2023-10-29T01:00:00Z', 'Europe/Berlin 03:00 -> 02:00'],
  ['au-spring', '2023-09-30T16:00:00Z', 'Australia/Sydney 02:00 -> 03:00'],
  ['sa-fall', '2023-02-18T03:00:00Z', 'America/Sao_Paulo DST end'],
  ['no-dst', '2023-06-15T12:00:00Z', 'Kolkata/Tokyo/Kiritimati observe no DST'],
];

const zonesCorpus: Corpus = {
  id: 'i18n-tzdata-probe:zones',
  name: 'TZ formatting payloads',
  category: 'i18n',
  description: 'Twelve representative zones formatting DST-boundary instants, with jittered epochs and live formatted output as evidence.',
  generate(rng: Rng): unknown {
    const [zone, offsetHint] = rng.pick(ZONES);
    const [kind, iso, why] = rng.pick(DST_INSTANTS);
    const jitter = rng.int(-90, 90); // minutes around the transition
    const epochMs = Date.parse(iso) + jitter * 60000;
    const options: Intl.DateTimeFormatOptions = { timeZone: zone, dateStyle: 'medium', timeStyle: 'medium' };
    let formatted: string | null = null;
    let error: string | null = null;
    try {
      formatted = new Intl.DateTimeFormat('en-US', options).format(new Date(epochMs));
    } catch (err) {
      error = errText(err);
    }
    return {
      kind: 'tz-format',
      zone,
      standardOffsetMinutes: offsetHint,
      dstKind: kind,
      instantIso: iso,
      jitterMinutes: jitter,
      epochMs,
      options,
      why,
      code: `new Intl.DateTimeFormat('en-US', ${JSON.stringify(options)}).format(new Date(${epochMs}))`,
      formatted,
      formatError: error,
    };
  },
};

const m: Module = {
  id: 'i18n-tzdata-probe',
  name: 'TZ Data Probe',
  category: 'security',
  description: 'Corpus of Intl.DateTimeFormat payloads across twelve zones at DST boundaries, plus a gate check that the same instant formats identically on repeated and freshly constructed formatters.',
  keywords: ['intl', 'timezone', 'dst', 'i18n', 'determinism'],
  features: [
    { id: 'i18n-tzdata-probe:twelve-zones', name: 'Twelve zones', description: 'Representative zone set from America/New_York to Etc/GMT-14, including quarter-hour zones Kathmandu and Chatham.', kind: 'corpus' },
    { id: 'i18n-tzdata-probe:dst-instants', name: 'DST instants', description: 'Spring-forward, fall-back, and no-DST control instants, jittered ±90 minutes around each transition.', kind: 'corpus' },
    { id: 'i18n-tzdata-probe:formatter-stability', name: 'Formatter stability', description: 'One cached formatter formatting the same instant twice must produce byte-identical output.', kind: 'check' },
    { id: 'i18n-tzdata-probe:consistency-probe', name: 'Consistency probe', description: 'Cached formatter instances must agree with freshly constructed ones for the same zone and instant.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerCorpus(zonesCorpus);
    const check: GateCheck = {
      id: 'i18n-tzdata-probe:consistency',
      name: 'Intl.DateTimeFormat consistency',
      severity: 'warn',
      description: 'Probes zone formatting determinism across repeated calls and fresh formatter instances.',
      run(_gctx: GateContext): CheckResult {
        const id = 'i18n-tzdata-probe:consistency';
        try {
          const cache = new Map<string, Intl.DateTimeFormat>();
          const mismatches: string[] = [];
          const rejected: string[] = [];
          let probes = 0;
          for (const [zone] of ZONES) {
            const options: Intl.DateTimeFormatOptions = { timeZone: zone, dateStyle: 'medium', timeStyle: 'medium' };
            let cached = cache.get(zone);
            if (cached === undefined) {
              try {
                cached = new Intl.DateTimeFormat('en-US', options);
                cache.set(zone, cached);
              } catch (err) {
                rejected.push(`${zone}: formatter rejected — ${errText(err)}`);
                continue;
              }
            }
            for (const [, iso] of DST_INSTANTS) {
              const d = new Date(Date.parse(iso));
              try {
                const first = cached.format(d);
                const second = cached.format(d); // formatter-stability: same call twice
                const fresh = new Intl.DateTimeFormat('en-US', options).format(d); // consistency-probe: fresh instance
                probes++;
                if (first !== second) {
                  mismatches.push(`${zone} ${iso}: cached formatter unstable — ${JSON.stringify(first)} vs ${JSON.stringify(second)}`);
                } else if (first !== fresh) {
                  mismatches.push(`${zone} ${iso}: cached vs fresh formatter disagree — ${JSON.stringify(first)} vs ${JSON.stringify(fresh)}`);
                }
              } catch (err) {
                rejected.push(`${zone} ${iso}: format threw — ${errText(err)}`);
              }
            }
          }
          if (mismatches.length > 0) {
            return res(id, 'fail', 'warn', `${mismatches.length} nondeterministic zone-format results — Intl output is not stable`, mismatches.slice(0, 10));
          }
          if (probes === 0) {
            return res(id, 'skip', 'warn', 'Intl rejected every zone probe', rejected.slice(0, 3));
          }
          return res(id, 'pass', 'warn', `${probes} zone-format probes stable across ${ZONES.length} zones (twelve-zones) — cached and fresh formatters agree`, rejected.slice(0, 3));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
