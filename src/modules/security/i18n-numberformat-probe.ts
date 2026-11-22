import type { CheckResult, Corpus, GateCheck, GateContext, Module, Rng } from '../../types.js';

/**
 * i18n-numberformat-probe — corpus of Intl.NumberFormat edge formats (ar
 * digit sets, German dot grouping, hi-IN lakh grouping, EUR narrow symbol)
 * plus a determinism probe: the same (locale, options, value) formatted
 * twice and through a second formatter instance must produce byte-identical
 * output. Round-trip parsing is intentionally skipped — formatting output
 * alone is the contract under test.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

interface FmtSpec {
  locale: string;
  opts: Record<string, unknown>;
  note: string;
}

/** digit-sets, grouping-styles, and narrow-currency in one battery. */
const FORMAT_SPECS: ReadonlyArray<FmtSpec> = [
  { locale: 'ar-EG', opts: {}, note: 'default arabic-indic digit set (digit-sets)' },
  { locale: 'en-u-nu-arab', opts: {}, note: 'latin locale forced onto the arab digit set (digit-sets)' },
  { locale: 'de-DE', opts: {}, note: 'dot thousands grouping, comma decimal mark (grouping-styles)' },
  { locale: 'hi-IN', opts: {}, note: 'lakh/crore grouping: 12,34,567 (grouping-styles)' },
  { locale: 'en-IN', opts: {}, note: 'lakh grouping with latin digits (grouping-styles)' },
  { locale: 'de-DE', opts: { style: 'currency', currency: 'EUR', currencyDisplay: 'narrowSymbol' }, note: 'EUR narrow symbol (narrow-currency)' },
  { locale: 'en-US', opts: { notation: 'scientific' }, note: 'scientific notation determinism' },
];

const VALUES: readonly number[] = [123456.789, 12345678, -9876.54, 0.5, 1000];

const edgesCorpus: Corpus = {
  id: 'i18n-numberformat-probe:edges',
  name: 'Number format edges',
  category: 'i18n',
  description: 'Edge format specs (digit sets, groupings, narrow currency) applied to boundary values, with live formatted output as evidence.',
  generate(rng: Rng): unknown {
    const spec = rng.pick(FORMAT_SPECS);
    const value = rng.pick(VALUES);
    let formatted: string | null = null;
    let error: string | null = null;
    try {
      formatted = new Intl.NumberFormat(spec.locale, spec.opts as Intl.NumberFormatOptions).format(value);
    } catch (err) {
      error = errText(err);
    }
    return {
      kind: 'numberformat-edge',
      locale: spec.locale,
      opts: spec.opts,
      note: spec.note,
      value,
      code: `new Intl.NumberFormat('${spec.locale}', ${JSON.stringify(spec.opts)}).format(${value})`,
      formatted,
      formatError: error,
    };
  },
};

const m: Module = {
  id: 'i18n-numberformat-probe',
  name: 'Number Format Probe',
  category: 'security',
  description: 'Intl.NumberFormat edge-format corpus (arab digits, dot and lakh groupings, EUR narrow symbol) plus a gate check that repeated and cross-instance formatting is byte-identical.',
  keywords: ['intl', 'numberformat', 'i18n', 'grouping', 'currency', 'determinism'],
  features: [
    { id: 'i18n-numberformat-probe:digit-sets', name: 'Digit sets', description: 'ar-EG default and forced en-u-nu-arab arabic-indic digit coverage.', kind: 'corpus' },
    { id: 'i18n-numberformat-probe:grouping-styles', name: 'Grouping styles', description: 'German dot grouping, hi-IN lakh/crore grouping, and en-IN lakh grouping with latin digits.', kind: 'corpus' },
    { id: 'i18n-numberformat-probe:narrow-currency', name: 'Narrow currency', description: 'EUR formatted with currencyDisplay narrowSymbol in a German locale.', kind: 'corpus' },
    { id: 'i18n-numberformat-probe:output-determinism', name: 'Output determinism', description: 'Same value formatted twice and through a second formatter instance must produce identical strings.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerCorpus(edgesCorpus);
    const check: GateCheck = {
      id: 'i18n-numberformat-probe:determinism',
      name: 'Intl.NumberFormat determinism',
      severity: 'warn',
      description: 'Probes repeated and cross-instance formatting across the edge spec battery.',
      run(_gctx: GateContext): CheckResult {
        const id = 'i18n-numberformat-probe:determinism';
        try {
          const mismatches: string[] = [];
          const rejected: string[] = [];
          let formats = 0;
          for (const spec of FORMAT_SPECS) {
            let first: Intl.NumberFormat;
            try {
              first = new Intl.NumberFormat(spec.locale, spec.opts as Intl.NumberFormatOptions);
            } catch (err) {
              rejected.push(`${spec.locale} ${JSON.stringify(spec.opts)}: formatter rejected — ${errText(err)}`);
              continue;
            }
            for (const value of VALUES) {
              try {
                const a = first.format(value);
                const b = first.format(value); // output-determinism: same call twice
                const second = new Intl.NumberFormat(spec.locale, spec.opts as Intl.NumberFormatOptions).format(value); // second instance
                formats++;
                if (a !== b) {
                  mismatches.push(`${spec.locale} ${value}: repeated format unstable — ${JSON.stringify(a)} vs ${JSON.stringify(b)}`);
                } else if (a !== second) {
                  mismatches.push(`${spec.locale} ${value}: formatter instances disagree — ${JSON.stringify(a)} vs ${JSON.stringify(second)}`);
                }
              } catch (err) {
                rejected.push(`${spec.locale} ${value}: format threw — ${errText(err)}`);
              }
            }
          }
          if (mismatches.length > 0) {
            return res(id, 'fail', 'warn', `${mismatches.length} nondeterministic number formats — output varies across calls or instances`, mismatches.slice(0, 10));
          }
          if (formats === 0) {
            return res(id, 'skip', 'warn', 'Intl rejected every numberformat probe', rejected.slice(0, 3));
          }
          return res(id, 'pass', 'warn', `${formats} number formats deterministic across ${FORMAT_SPECS.length} specs — repeated and cross-instance output identical`, rejected.slice(0, 3));
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
