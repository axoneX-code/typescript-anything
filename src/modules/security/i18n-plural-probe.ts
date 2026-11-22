import type { CheckResult, Corpus, GateCheck, GateContext, Module, Rng } from '../../types.js';

/**
 * i18n-plural-probe — cardinal PluralRules torture. The corpus generates
 * (locale, n) pairs across six locales including 0, 1, 2, fractions like 1.5,
 * and negatives; the gate check requires select() to return the identical
 * category on repeated calls and across fresh PluralRules instances, and
 * verifies well-established CLDR cardinal rules as hints where they are
 * stable (cardinal-categories).
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** six-locales: en/ru/ar/pl/he/ja cover one/other, few/many, zero/two, and no plurals at all. */
const LOCALES: readonly string[] = ['en', 'ru', 'ar', 'pl', 'he', 'ja'];

/** fractional-negatives included: 0, 1, 2, 3, 5, 11, 21, 100, 1.5, 2.5, -1, -1.5. */
const NS: readonly number[] = [0, 1, 2, 3, 5, 11, 21, 100, 1.5, 2.5, -1, -1.5];

/** cardinal-categories: CLDR cardinal rules that are stable across ICU versions. */
const HINTS: Readonly<Record<string, Record<string, string>>> = {
  en: { '0': 'other', '1': 'one', '2': 'other', '1.5': 'other', '-1': 'one' },
  ru: { '0': 'many', '1': 'one', '2': 'few', '5': 'many', '11': 'many', '21': 'one', '1.5': 'other', '-1': 'one' },
  ar: { '0': 'zero', '1': 'one', '2': 'two', '3': 'few', '11': 'many', '100': 'other', '1.5': 'other', '-1': 'one' },
  pl: { '0': 'many', '1': 'one', '2': 'few', '5': 'many', '11': 'many', '21': 'many', '1.5': 'other', '-1': 'one' },
  he: { '1': 'one', '2': 'two', '1.5': 'other', '-1': 'one' },
  ja: { '0': 'other', '1': 'other', '2': 'other', '1.5': 'other' },
};

const cardinalsCorpus: Corpus = {
  id: 'i18n-plural-probe:cardinals',
  name: 'Plural rules payloads',
  category: 'i18n',
  description: 'Cardinal (locale, n) pairs including zero, fractions, and negatives, with the CLDR hint where one is established.',
  generate(rng: Rng): unknown {
    const locale = rng.pick(LOCALES);
    const n = rng.pick(NS);
    let selected: string | null = null;
    let error: string | null = null;
    try {
      selected = new Intl.PluralRules(locale).select(n);
    } catch (err) {
      error = errText(err);
    }
    return {
      kind: 'plural-cardinal',
      locale,
      n,
      hint: HINTS[locale]?.[String(n)] ?? null,
      code: `new Intl.PluralRules('${locale}').select(${n})`,
      selected,
      selectError: error,
    };
  },
};

const m: Module = {
  id: 'i18n-plural-probe',
  name: 'Plural Rules Probe',
  category: 'security',
  description: 'PluralRules cardinal corpus across six locales with zero/fractional/negative operands, plus a gate check that select() is stable and matches stable CLDR cardinal hints.',
  keywords: ['intl', 'pluralrules', 'i18n', 'cardinal', 'cldr', 'determinism'],
  features: [
    { id: 'i18n-plural-probe:cardinal-categories', name: 'Cardinal categories', description: 'Verifies stable CLDR cardinal hints — one/two/few/many/other (plus ar zero) — against live select() output.', kind: 'check' },
    { id: 'i18n-plural-probe:six-locales', name: 'Six locales', description: 'en, ru, ar, pl, he, ja — covering every category split from none to six-way.', kind: 'corpus' },
    { id: 'i18n-plural-probe:fractional-negatives', name: 'Fractional negatives', description: 'Operands include 0, 1.5, 2.5, -1, and -1.5 alongside plain cardinals.', kind: 'corpus' },
    { id: 'i18n-plural-probe:select-stability', name: 'Select stability', description: 'select() must return the same category on repeated calls and across fresh PluralRules instances.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerCorpus(cardinalsCorpus);
    const check: GateCheck = {
      id: 'i18n-plural-probe:stability',
      name: 'Intl.PluralRules stability',
      severity: 'warn',
      description: 'Probes select() determinism and stable CLDR cardinal hints across the six-locale battery.',
      run(_gctx: GateContext): CheckResult {
        const id = 'i18n-plural-probe:stability';
        try {
          const mismatches: string[] = [];
          const rejected: string[] = [];
          let selections = 0;
          let hintChecks = 0;
          for (const locale of LOCALES) {
            let rules: Intl.PluralRules;
            try {
              rules = new Intl.PluralRules(locale);
            } catch (err) {
              rejected.push(`${locale}: PluralRules rejected — ${errText(err)}`);
              continue;
            }
            for (const n of NS) {
              try {
                const first = rules.select(n);
                const second = rules.select(n); // select-stability: repeated call
                const fresh = new Intl.PluralRules(locale).select(n); // fresh instance
                selections++;
                if (first !== second || first !== fresh) {
                  mismatches.push(`${locale} select(${n}): unstable — ${first}/${second}/${fresh}`);
                  continue;
                }
                const hint = HINTS[locale]?.[String(n)];
                if (hint !== undefined) {
                  hintChecks++;
                  if (first !== hint) {
                    mismatches.push(`${locale} select(${n}) = ${first}, stable CLDR hint says ${hint} (cardinal-categories)`);
                  }
                }
              } catch (err) {
                rejected.push(`${locale} select(${n}) threw — ${errText(err)}`);
              }
            }
          }
          if (mismatches.length > 0) {
            return res(id, 'fail', 'warn', `${mismatches.length} plural-rule mismatches — select() unstable or CLDR hints broken`, mismatches.slice(0, 10));
          }
          if (selections === 0) {
            return res(id, 'skip', 'warn', 'Intl rejected every plural probe', rejected.slice(0, 3));
          }
          return res(id, 'pass', 'warn', `${selections} select() calls stable across ${LOCALES.length} locales; ${hintChecks} CLDR cardinal hints verified`, rejected.slice(0, 3));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
