import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-locale-turkish — locale-sensitive casing traps. The four i-forms
 * (i, I, İ U+0130, ı U+0131) fold differently under 'tr' than under the
 * default locale; German ß uppercases to SS; Greek final sigma ς only exists
 * at word ends. Every payload carries the runtime's own observed case maps.
 */

const DOTTED_I: string = '\u0130';   // İ — capital I with dot (length 1)
const DOTLESS_I = '\u0131'; // ı — dotless i
const CASE_POOL = ['i', 'I', DOTTED_I, DOTLESS_I] as const;
const TR_WORDS = [
  'istanbul', 'Istanbul', '\u0130stanbul', '\u0131stanbul',
  'isim', 'ISIM', '\u0130S\u0130M',
  'ilk', 'ILK', '\u0130LK',
  'd\u0131\u015f', 'DI\u015e',
] as const;
const SS_WORDS = [
  'stra\u00dfe', 'STRASSE', 'Strasse',
  'gro\u00df', 'GROSS', 'Gross',
  '\u1e9e', 'GROSS\u1e9e', 'ma\u00df', 'MASS',
] as const;
const SIGMA_WORDS = [
  '\u03bf\u03b4\u03b9\u03ba\u03bf\u03c2',  // οδικός — correct final sigma
  '\u03bf\u03b4\u03b9\u03ba\u03bf\u03c3',  // οδικοσ — naive lowercase result
  '\u039f\u0394\u0399\u039a\u039f\u03a3',  // ΟΔΙΚΟΣ
  '\u03c3', '\u03c2', '\u03a3',             // σ ς Σ
  '\u03c3\u03bf\u03c6\u03bf\u03c3',
] as const;

function caseMap(text: string, locale: string): Record<string, unknown> {
  return {
    text,
    naiveLower: text.toLowerCase(),
    naiveUpper: text.toUpperCase(),
    localeLower: text.toLocaleLowerCase(locale),
    localeUpper: text.toLocaleUpperCase(locale),
  };
}

const iDottedCorpus: Corpus = {
  id: 'fuzz-locale-turkish:i-dotted',
  name: 'Dotted I permutations',
  category: 'locale',
  description: 'Turkish words and i/I/İ/ı permutations with naive and tr-locale case maps recorded side by side.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      return caseMap(rng.pick(TR_WORDS), 'tr');
    }
    // Identifier-grade permutation of the four dotted/dotless forms.
    let text = '';
    for (let i = 0; i < rng.int(4, 8); i++) text += rng.pick(CASE_POOL);
    return caseMap(text, 'tr');
  },
};

const dotlessCorpus: Corpus = {
  id: 'fuzz-locale-turkish:dotless',
  name: 'Dotless ı traps',
  category: 'locale',
  description: 'Case-insensitive equality that flips between naive and Turkish folds, plus the decomposed İ spelling.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const a = rng.pick(CASE_POOL);
      const b = rng.pick(CASE_POOL);
      return {
        a,
        b,
        naiveEqualFold: a.toLowerCase() === b.toLowerCase(),
        trEqualFold: a.toLocaleLowerCase('tr') === b.toLocaleLowerCase('tr'),
        codeUnits: [a.length, b.length],
      };
    }
    // U+0130 exists both as one unit (precomposed) and as I + combining dot above (two units).
    return {
      precomposed: DOTTED_I,
      decomposed: 'I\u0307',
      equalRaw: DOTTED_I === 'I\u0307',
      nfdEqual: DOTTED_I.normalize('NFD') === 'I\u0307',
    };
  },
};

const sharpSCorpus: Corpus = {
  id: 'fuzz-locale-turkish:sharp-s',
  name: 'Sharp s folds',
  category: 'locale',
  description: 'ß and capital ẞ (U+1E9E) words whose uppercase explodes to two characters (SS) — a length-changing map.',
  generate(rng: Rng): unknown {
    const word = rng.pick(SS_WORDS);
    const mapped = caseMap(word, 'de');
    return {
      ...mapped,
      upperLengthDelta: String(mapped.localeUpper).length - word.length,
      explodesToUpper: word.includes('\u00df') || word.includes('\u1e9e'),
    };
  },
};

const sigmaCorpus: Corpus = {
  id: 'fuzz-locale-turkish:final-sigma',
  name: 'Greek final sigma',
  category: 'locale',
  description: 'Words ending (and not ending) in ς: naive toLowerCase maps Σ→σ and loses the final form.',
  generate(rng: Rng): unknown {
    const text = rng.pick(SIGMA_WORDS);
    return {
      text,
      hasFinalSigma: text.includes('\u03c2'),
      naiveLower: text.toLowerCase(),
      naiveUpper: text.toUpperCase(),
      lowerLostFinalForm: text.toUpperCase().toLowerCase() !== text,
    };
  },
};

const m: Module = {
  id: 'fuzz-locale-turkish',
  name: 'Turkish / Locale Casing Fuzzer',
  category: 'fuzz',
  description: 'Turkish İ/ı casing traps, German ß→SS folds, and Greek final-sigma context casing, with observed maps recorded.',
  keywords: ['locale', 'turkish', 'casing', 'i18n', 'sigma', 'fuzz'],
  features: [
    { id: 'fuzz-locale-turkish:turkish-i', name: 'Turkish i-forms', description: 'i/I/İ/ı words and permutations with naive vs tr-locale case maps.', kind: 'corpus' },
    { id: 'fuzz-locale-turkish:dotless-ı', name: 'Dotless ı', description: 'Equality that flips between folds and the precomposed/decomposed İ pair.', kind: 'corpus' },
    { id: 'fuzz-locale-turkish:sharp-s', name: 'Sharp s', description: 'ß and ẞ words whose uppercase is a two-character expansion.', kind: 'corpus' },
    { id: 'fuzz-locale-turkish:final-sigma', name: 'Final sigma', description: 'ς/σ/Σ context casing where round-trips lose the final form.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(iDottedCorpus);
    ctx.registerCorpus(dotlessCorpus);
    ctx.registerCorpus(sharpSCorpus);
    ctx.registerCorpus(sigmaCorpus);
  },
};

export default m;
