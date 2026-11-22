import type { CheckResult, Corpus, GateCheck, GateContext, Module, Rng } from '../../types.js';

/**
 * i18n-collation-probe — locale collation torture. The corpus emits
 * sorted-order-sensitive payload pairs for German base vs phonebook,
 * Swedish accents-last, Chinese pinyin, and traditional Spanish digraphs.
 * The gate check instantiates three fresh Intl.Collator objects per locale
 * and requires compare() to be identical across all three instances and
 * antisymmetric under argument swap — collator-stability under
 * three-instantiations.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** locale-torture-set: collations whose orderings disagree on the same letters. */
const LOCALES: ReadonlyArray<{ locale: string; note: string }> = [
  { locale: 'de', note: 'base German: a-umlaut treated as plain a' },
  { locale: 'de-u-co-phonebook', note: 'phonebook: a-umlaut expands to ae' },
  { locale: 'sv', note: 'Swedish: accented letters sort after z (accents-last)' },
  { locale: 'zh', note: 'pinyin ordering by reading, not codepoint' },
  { locale: 'es-u-co-trad', note: 'traditional: ch and ll behave as digraphs' },
  { locale: 'en', note: 'baseline ordering' },
];

/** order-sensitive-payloads: pairs whose relative order flips across the torture set. */
const PAIRS: ReadonlyArray<{ pair: readonly [string, string]; flips: string }> = [
  { pair: ['\u00e4', 'ad'], flips: 'de base (a-umlaut ~ a, so umlaut first) vs de-u-co-phonebook (ae, so ad first)' },
  { pair: ['\u00e4', 'z'], flips: 'sv sorts a-umlaut after z; de base sorts it before z' },
  { pair: ['\u4e2d', '\u963f'], flips: 'zh pinyin: a-reading word before zhong-reading word — the reverse of codepoint order' },
  { pair: ['co', 'ch'], flips: 'es-u-co-trad treats ch as a digraph after all plain-c words; modern es orders h before o' },
  { pair: ['\u00c4', 'Z'], flips: 'sv uppercase accented ordering vs baseline' },
];

const ordersCorpus: Corpus = {
  id: 'i18n-collation-probe:orders',
  name: 'Collation order payloads',
  category: 'i18n',
  description: 'Order-sensitive word pairs with the locale whose collation decides the order and the documented flip between collations.',
  generate(rng: Rng): unknown {
    const l = rng.pick(LOCALES);
    const p = rng.pick(PAIRS);
    const [a, b] = p.pair;
    let sign: number | null = null;
    try {
      sign = Math.sign(new Intl.Collator(l.locale).compare(a, b));
    } catch {
      sign = null;
    }
    return {
      kind: 'collation-order-sensitive',
      locale: l.locale,
      localeNote: l.note,
      a,
      b,
      flips: p.flips,
      code: `new Intl.Collator('${l.locale}').compare('${a}', '${b}')`,
      liveSign: sign,
    };
  },
};

const m: Module = {
  id: 'i18n-collation-probe',
  name: 'Collation Probe',
  category: 'security',
  description: 'Collation torture corpus (de phonebook, sv accents-last, zh pinyin, es traditional) plus a gate check that compare() is identical across three collator instantiations and antisymmetric under swap.',
  keywords: ['intl', 'collator', 'sort', 'i18n', 'locale', 'determinism'],
  features: [
    { id: 'i18n-collation-probe:collator-stability', name: 'Collator stability', description: 'compare() results must not depend on which collator instance evaluated them.', kind: 'check' },
    { id: 'i18n-collation-probe:three-instantiations', name: 'Three instantiations', description: 'Every comparison runs through three freshly constructed Intl.Collator objects per locale.', kind: 'check' },
    { id: 'i18n-collation-probe:locale-torture-set', name: 'Locale torture set', description: 'de, de-u-co-phonebook, sv, zh, es-u-co-trad, and en baseline collations.', kind: 'corpus' },
    { id: 'i18n-collation-probe:order-sensitive-payloads', name: 'Order sensitive payloads', description: 'Word pairs whose order flips between collations, each carrying the documented flip.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(ordersCorpus);
    const check: GateCheck = {
      id: 'i18n-collation-probe:stability',
      name: 'Intl.Collator stability',
      severity: 'warn',
      description: 'Compares every torture pair with three fresh collators per locale and checks antisymmetry.',
      run(_gctx: GateContext): CheckResult {
        const id = 'i18n-collation-probe:stability';
        try {
          const mismatches: string[] = [];
          const rejected: string[] = [];
          let comparisons = 0;
          for (const { locale } of LOCALES) {
            let collators: Intl.Collator[];
            try {
              collators = [
                new Intl.Collator(locale),
                new Intl.Collator(locale),
                new Intl.Collator(locale),
              ]; // three-instantiations
            } catch (err) {
              rejected.push(`${locale}: collator rejected — ${errText(err)}`);
              continue;
            }
            for (const { pair } of PAIRS) {
              const [a, b] = pair;
              try {
                const signs = collators.map((c) => Math.sign(c.compare(a, b)));
                comparisons++;
                if (new Set(signs).size !== 1) {
                  mismatches.push(`${locale} ['${a}','${b}']: instances disagree — ${signs.join(',')}`);
                  continue;
                }
                const back = Math.sign(collators[0].compare(b, a));
                if (back !== -signs[0]) {
                  mismatches.push(`${locale} ['${a}','${b}']: antisymmetry broken — forward ${signs[0]}, reverse ${back}`);
                }
              } catch (err) {
                rejected.push(`${locale}: compare threw — ${errText(err)}`);
              }
            }
          }
          if (mismatches.length > 0) {
            return res(id, 'fail', 'warn', `${mismatches.length} unstable collation results — compare() varies across instances or argument order`, mismatches.slice(0, 10));
          }
          if (comparisons === 0) {
            return res(id, 'skip', 'warn', 'Intl rejected every collator probe', rejected.slice(0, 3));
          }
          return res(id, 'pass', 'warn', `${comparisons} collation comparisons stable across ${LOCALES.length} locales — three instances each, antisymmetric under swap`, rejected.slice(0, 3));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
