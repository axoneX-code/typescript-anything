import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-module-specifiers — import specifier hazards. Relative escapes
 * that walk out of the package root, case collisions that resolve only
 * on case-insensitive filesystems, Unicode confusables (Cyrillic o in a
 * Latin package name, NFC/NFD look-alikes), and extension traps (bare
 * specifiers, .js meaning .ts source, directory and query imports).
 * Every case computes its own hazard flags at generation time, so
 * resolver ports face a machine-checkable decision, not vibes.
 */

const BARE_PKGS = ['lodash', 'chalk', 'ms', 'debug', 'uuid'] as const;
const EXT_TRAPS = ['', '.js', '.ts', '.mjs', '.cjs', '.json', '/index.js', '?v=1', '.js.js'] as const;

/** Does the relative specifier climb above its starting root? */
function escapes(spec: string): boolean {
  let depth = 0;
  for (const seg of spec.split('/')) {
    if (seg === '..') depth--;
    else if (seg !== '.' && seg !== '') depth++;
    if (depth < 0) return true;
  }
  return false;
}

/** Any code point outside ASCII mixed into an otherwise-ASCII identifier? */
function mixedScripts(s: string): boolean {
  let ascii = 0;
  let other = 0;
  for (const ch of s) {
    if (ch.charCodeAt(0) < 0x80) ascii++;
    else other++;
  }
  return ascii > 0 && other > 0;
}

function isNfd(s: string): boolean {
  return s.normalize('NFC') !== s;
}

const escapeCorpus: Corpus = {
  id: 'fuzz-module-specifiers:escapes',
  name: 'Relative escapes',
  category: 'modules',
  description: 'Relative specifiers that climb above the package root or smuggle dot-dots through encodings and separators.',
  generate(rng: Rng): unknown {
    const spec = rng.pick([
      '../' + rng.string(rng.int(1, 6)),
      '../../' + rng.string(rng.int(1, 6)),
      '../../../etc/passwd',
      './..' + '/' + rng.string(3),
      '.%2e/' + rng.string(rng.int(1, 6)),
      './x/..\\..\\' + rng.string(rng.int(1, 6)),
    ]);
    return {
      kind: 'relative-escape', specifier: spec,
      escapesRoot: escapes(spec.replace(/%2e/gi, '..')),
      backslashSeparator: spec.includes('\\'),
      encodedDots: /%2e/i.test(spec),
      note: 'a resolver must refuse to resolve above the package root — dots percent-encoded or backslashed are still dots',
    };
  },
};

const nameCorpus: Corpus = {
  id: 'fuzz-module-specifiers:names',
  name: 'Case and unicode names',
  category: 'modules',
  description: 'Case collisions that resolve only on macOS/Windows, Cyrillic confusables in package names, and NFC/NFD-distinct local paths.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const base = rng.pick(BARE_PKGS);
      const swapped = base.charAt(0).toUpperCase() + base.slice(1);
      return {
        kind: 'case-collision', specifier: swapped,
        resembles: base,
        resolvesEverywhere: false,
        note: `${swapped} resolves only where the filesystem folds case — it is a typo, not a package`,
      };
    }
    if (mode === 1) {
      const base = rng.pick(BARE_PKGS);
      const poisoned = base.replace(/o/g, '\u043e').replace(/e/g, '\u0435'); // Cyrillic o/e look-alikes
      return {
        kind: 'confusable', specifier: poisoned,
        looksLike: base,
        mixedScripts: mixedScripts(poisoned),
        punycodeSafe: !mixedScripts(poisoned),
        note: 'Cyrillic look-alikes inside a Latin name are a supply-chain disguise — homoglyphs must be rejected',
      };
    }
    const stem = rng.pick(['café', 'résumé', 'naïve']);
    const nfc = stem.normalize('NFC');
    const nfd = stem.normalize('NFD');
    const pick = rng.bool() ? nfd : nfc;
    return {
      kind: 'nfc-nfd', specifier: './' + pick + '.js',
      nfcLength: nfc.length, nfdLength: nfd.length,
      isNfd: isNfd(pick),
      note: `NFC and NFD of '${stem}' differ by ${nfd.length - nfc.length} code units — caches and disk must agree on one form`,
    };
  },
};

const extCorpus: Corpus = {
  id: 'fuzz-module-specifiers:extensions',
  name: 'Extension traps',
  category: 'modules',
  description: 'Bare specifiers, .js files that map to .ts sources, directory imports, query fragments, and doubled extensions.',
  generate(rng: Rng): unknown {
    const ext = rng.pick(EXT_TRAPS);
    const base = rng.string(rng.int(3, 8)).toLowerCase().replace(/[^a-z0-9]/g, '') || 'mod';
    const spec = `./${base}${ext}`;
    return {
      kind: 'extension', specifier: spec,
      bare: ext === '',
      mapsToTsSource: ext === '.js',
      directoryImport: ext.startsWith('/') || ext.endsWith('/'),
      queryFragment: ext.startsWith('?'),
      doubled: ext === '.js.js',
      note: ext === '.js'
        ? 'in NodeNext ESM a .js specifier may load .ts source during porting — the extension is a runtime address, not the disk file'
        : `specifier ends with '${ext || '(nothing)'}' — resolver policy must state what that means instead of guessing`,
    };
  },
};

const m: Module = {
  id: 'fuzz-module-specifiers',
  name: 'Module Specifier Fuzzer',
  category: 'fuzz',
  description: 'Import specifier hazards — root escapes, case collisions, homoglyph and NFC/NFD confusables, extension traps — each case computing the hazard flags a correct resolver must reproduce.',
  keywords: ['modules', 'imports', 'specifier', 'resolution', 'homoglyph', 'fuzz'],
  features: [
    { id: 'fuzz-module-specifiers:relative-escape', name: 'Relative escape', description: 'Specifiers that climb above the package root, with encoded dots and backslash separators flagged by computed hazard bits.', kind: 'corpus' },
    { id: 'fuzz-module-specifiers:case-collisions', name: 'Case collisions', description: 'Case-swapped package names and local paths that resolve only on case-folding filesystems.', kind: 'corpus' },
    { id: 'fuzz-module-specifiers:unicode-confusables', name: 'Unicode confusables', description: 'Cyrillic look-alikes smuggled into Latin names and NFC/NFD-distinct paths, detected by script-mixing at generation time.', kind: 'corpus' },
    { id: 'fuzz-module-specifiers:extension-hazards', name: 'Extension hazards', description: 'Bare, .js-maps-to-.ts, directory, query, and doubled-extension traps with explicit resolution expectations.', kind: 'corpus' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(escapeCorpus);
      ctx.registerCorpus(nameCorpus);
      ctx.registerCorpus(extCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-module-specifiers: registration skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
