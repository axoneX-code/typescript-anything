import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-locale-german — collation-order torture. Code-point order disagrees
 * with German dictionary order, phonebook collation (de-DE-u-co-phonebk)
 * disagrees with the dictionary on umlauts, ß folds to SS, and case-ignorable
 * first letters make 'a' and 'Ä' sort together. Every verdict is computed
 * through a live Intl.Collator so the payload records what this runtime did.
 */

const UMLAUT_POOL = ['B\u00e4r', 'Bar', 'B\u00e4rte', 'Bart', 'bein', '\u00c4rger', 'Adler', 'Zebra', '\u00c4hre', 'Zoo', 'zoo'] as const;
const SS_POOL = ['Stra\u00dfe', 'STRASSE', 'strasse', 'Gro\u00df', 'gross', 'GROSS', 'Ma\u00df', 'MASS'] as const;
/** Pairs whose order flips or whose verdict changes between collations. */
const COLLATION_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Goz', 'G\u00f6tz'],        // dictionary: Goz < Götz; phonebook: Götz(=Goetz) < Goz
  ['Moeller', 'M\u00f6ller'], // dictionary: less; phonebook: equal
  ['B\u00e4r', 'Bar'],        // near-equal with a secondary difference
  ['\u00dcbel', 'Ubel'],
  ['Ofenbach', '\u00d6ffnen'],
  ['Mal', 'Mahl'],
];

const collatorCache = new Map<string, Intl.Collator>();

function collator(locale: string): Intl.Collator {
  let c = collatorCache.get(locale);
  if (!c) {
    try {
      c = new Intl.Collator(locale);
    } catch {
      c = new Intl.Collator('en'); // always available in Node
    }
    collatorCache.set(locale, c);
  }
  return c;
}

function verdict(cmp: number): string {
  return cmp < 0 ? 'less' : cmp > 0 ? 'greater' : 'equal';
}

const ssFoldCorpus: Corpus = {
  id: 'fuzz-locale-german:ss-fold',
  name: 'ß folds',
  category: 'locale',
  description: 'ß vs SS vs ss pairs where naive case folding disagrees with German-aware folding.',
  generate(rng: Rng): unknown {
    const a = rng.pick(SS_POOL);
    const b = rng.pick(SS_POOL);
    return {
      a,
      b,
      naiveFoldEqual: a.toLowerCase() === b.toLowerCase(),
      germanFoldEqual: a.toLocaleLowerCase('de') === b.toLocaleLowerCase('de'),
      naiveUpper: a.toUpperCase(),
      germanUpper: a.toLocaleUpperCase('de'),
    };
  },
};

const umlautOrderCorpus: Corpus = {
  id: 'fuzz-locale-german:umlaut-order',
  name: 'Umlaut vs code-point order',
  category: 'locale',
  description: 'Word pairs sorted one way by UTF-16 code points and the other way by German dictionary collation.',
  generate(rng: Rng): unknown {
    const a = rng.pick(UMLAUT_POOL);
    const b = rng.pick(UMLAUT_POOL);
    const codePoints = verdict(a < b ? -1 : a > b ? 1 : 0);
    return {
      a,
      b,
      codePointOrder: codePoints,
      dictionaryOrder: verdict(collator('de-DE').compare(a, b)),
      disagree: codePoints !== verdict(collator('de-DE').compare(a, b)),
    };
  },
};

const phonebkCorpus: Corpus = {
  id: 'fuzz-locale-german:phonebk',
  name: 'Phonebook collation',
  category: 'locale',
  description: 'Handpicked pairs whose verdict flips between de-DE dictionary and de-DE-u-co-phonebk (ä→ae, ö→oe, ü→ue).',
  generate(rng: Rng): unknown {
    const [a, b] = rng.pick(COLLATION_PAIRS);
    const dictionary = verdict(collator('de-DE').compare(a, b));
    const phonebk = verdict(collator('de-DE-u-co-phonebk').compare(a, b));
    return { a, b, dictionary, phonebk, disagree: dictionary !== phonebk };
  },
};

const caseIgnorableCorpus: Corpus = {
  id: 'fuzz-locale-german:case-ignorable',
  name: 'Case-ignorable first letters',
  category: 'locale',
  description: 'Sorted arrays where a/A/ä/Ä must land together and case-insensitive equality spans umlauts.',
  generate(rng: Rng): unknown {
    const words = ['a', 'A', '\u00e4', '\u00c4', 'Adler', 'adler', '\u00e4lter', '\u00c4lter'].filter(() => rng.bool());
    if (words.length < 2) words.push('a', '\u00c4');
    const a = rng.pick(words);
    const b = rng.pick(words);
    return {
      words,
      naiveEqual: a === b,
      foldEqual: a.toLocaleLowerCase('de') === b.toLocaleLowerCase('de'),
      collationVerdict: verdict(collator('de-DE-u-co-phonebk').compare(a, b)),
    };
  },
};

const m: Module = {
  id: 'fuzz-locale-german',
  name: 'German Collation Fuzzer',
  category: 'fuzz',
  description: 'ß folding, umlaut collation vs code points, phonebook-vs-dictionary verdicts, and case-ignorable first letters.',
  keywords: ['german', 'collation', 'phonebook', 'umlaut', 'icu', 'fuzz'],
  features: [
    { id: 'fuzz-locale-german:ss-fold', name: 'ß folding', description: 'ß/SS/ss pairs whose naive and German-aware case folds disagree.', kind: 'corpus' },
    { id: 'fuzz-locale-german:umlaut-order', name: 'Umlaut ordering', description: 'Pairs whose code-point order disagrees with de-DE dictionary order.', kind: 'corpus' },
    { id: 'fuzz-locale-german:phonebk', name: 'Phonebook collation', description: 'Handpicked pairs whose comparison verdict flips under de-DE-u-co-phonebk.', kind: 'corpus' },
    { id: 'fuzz-locale-german:case-ignorable', name: 'Case-ignorable letters', description: 'a/A/ä/Ä groups that collation treats as one family while === sees four.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(ssFoldCorpus);
    ctx.registerCorpus(umlautOrderCorpus);
    ctx.registerCorpus(phonebkCorpus);
    ctx.registerCorpus(caseIgnorableCorpus);
  },
};

export default m;
