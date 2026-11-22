import path from 'node:path';
import type { CliContext, CommandSpec, Corpus, Module, Rng } from '../../types.js';
import { nowIso, walkFiles, writeJson } from '../../util.js';

/**
 * fs-case-collision — the `ta case-audit` command: walks the project files,
 * builds a lowercase map of every path, and reports paths that differ only
 * by letter case as error findings (they clobber each other on macOS/Windows
 * checkouts). The report lands in .ta/case-collisions.json, and a fuzz
 * corpus generates case-clashing filename pairs.
 */

const CASE_TORTURE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Index.ts', 'index.ts'],
  ['README.md', 'readme.MD'],
  ['Cache.json', 'cache.json'],
  ['Foo.Bar.ts', 'foo.bar.TS'],
  ['I18n.js', 'i18n.js'],
  ['ASCII.js', 'ascII.js'],
];

const casePairsCorpus: Corpus = {
  id: 'fs-case-collision:torture-pairs',
  name: 'Case-clashing filenames',
  category: 'fs',
  description: 'Filename pairs that collide when the filesystem folds case: plain, dotted, double-extension, and differing only in one letter.',
  generate(rng: Rng): unknown {
    const [a, b] = rng.pick(CASE_TORTURE_PAIRS);
    return {
      a,
      b,
      clash: a.toLowerCase() === b.toLowerCase(),
      dir: rng.pick(['src', 'lib', 'SRC', 'Lib']),
      joined: [rng.pick(['src', 'lib']), a.toLowerCase() === b.toLowerCase() ? b : a].join('/'),
      lengthDelta: a.length - b.length,
    };
  },
};

const caseAuditCommand: CommandSpec = {
  name: 'case-audit',
  summary: 'Detect project file paths that differ only by letter case (error findings) and write .ta/case-collisions.json.',
  usage: 'ta case-audit [--entry <dir>]',
  run: async (args, ctx: CliContext) => {
    const root = typeof args.flags.entry === 'string' ? path.resolve(ctx.config.root, String(args.flags.entry)) : ctx.config.entry;
    const files = await walkFiles(root);

    // lowercase-map: fold every path and remember the originals it swallows
    const lower = new Map<string, string[]>();
    for (const f of files) {
      const key = f.path.toLowerCase();
      const list = lower.get(key) ?? [];
      list.push(f.path);
      lower.set(key, list);
    }
    const collisions = [...lower.entries()]
      .filter(([, paths]) => paths.length > 1)
      .map(([key, paths]) => ({ lower: key, paths: [...paths].sort() }));

    const caseInsensitiveFs = process.platform === 'darwin' || process.platform === 'win32';
    await writeJson(path.join(ctx.config.artifactsDir, 'case-collisions.json'), {
      version: 1,
      ts: nowIso(),
      root,
      platform: process.platform,
      scanned: files.length,
      collisions,
      caseInsensitiveFs,
    });

    for (const c of collisions) {
      ctx.log.error(`case collision: ${c.paths.join(' <-> ')} — both fold to '${c.lower}'`);
    }
    if (collisions.length > 0 && !caseInsensitiveFs) {
      ctx.log.warn(`cross-platform warning: ${collisions.length} collision(s) are latent on ${process.platform} but would overwrite each other on macOS/Windows checkouts`);
    }

    ctx.log.table([{ scanned: String(files.length), collisions: String(collisions.length), platform: process.platform, caseInsensitiveFs: String(caseInsensitiveFs) }]);
    if (collisions.length === 0) {
      ctx.log.info(`case audit clean: ${files.length} path(s) scanned, no lowercase fold collisions — safe on case-insensitive filesystems`);
      return 0;
    }
    return 1;
  },
};

const m: Module = {
  id: 'fs-case-collision',
  name: 'Case Collision Audit',
  category: 'watch',
  description: 'Walks the project files into a lowercase map and reports paths that differ only by letter case as errors with a cross-platform warning, writing .ta/case-collisions.json.',
  keywords: ['case', 'collision', 'case-insensitive', 'audit', 'cross-platform'],
  features: [
    { id: 'fs-case-collision:lowercase-map', name: 'Lowercase map', description: 'Every walked path is folded to lowercase and grouped, preserving the original spellings for comparison.', kind: 'command' },
    { id: 'fs-case-collision:collision-detect', name: 'Collision detect', description: 'Any lowercase key holding two or more distinct original paths is an error finding: both files cannot coexist on case-insensitive filesystems.', kind: 'command' },
    { id: 'fs-case-collision:json-report', name: 'JSON report', description: 'The scan size, platform, and full collision list are written to .ta/case-collisions.json for CI; the command exits 1 when collisions exist.', kind: 'command' },
    { id: 'fs-case-collision:cross-platform-warn', name: 'Cross-platform warn', description: 'On case-sensitive platforms latent collisions get an explicit warning that macOS/Windows checkouts would clobber the files.', kind: 'command' },
    { id: 'fs-case-collision:torture-pairs', name: 'Torture pairs corpus', description: 'A fuzz corpus of filename pairs that clash under case folding: plain, dotted, double-extension, and one-letter differences.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCommand(caseAuditCommand);
    ctx.registerCorpus(casePairsCorpus);
  },
};

export default m;
