import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Dirent } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * swap-exports-map — the `ta exports` command: walks the port source dir
 * and generates a package.json "exports" map (written to
 * .ta/exports-map.json) with one subpath per entry file, a types-first
 * condition order (types, import, require), directory-index sugar, and
 * deprecation wrappers for subpaths named via --deprecate.
 */

const CODE_EXT = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

async function walk(dir: string, out: string[], depth: number): Promise<void> {
  if (depth > 8) return;
  const entries: Dirent[] = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[]);
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walk(full, out, depth + 1);
    else if (e.isFile() && CODE_EXT.test(e.name)) out.push(full);
  }
}

function parseList(flag: string | boolean | undefined): string[] {
  if (typeof flag !== 'string') return [];
  return flag.split(',').map((s) => s.trim()).filter((s) => s !== '');
}

const exportsCommand: CommandSpec = {
  name: 'exports',
  summary: 'Generate a package.json exports map for the ported package (.ta/exports-map.json).',
  usage: 'ta exports [--src <dir>] [--dist <dir>] [--conditions node] [--deprecate a,b] [--print] [--js-first]',
  description:
    'Walks the source dir, emits one exports subpath per entry file with types-first conditions (types, then custom conditions, then import/require), collapses index files to directory subpaths, wraps deprecated subpaths, and writes the map to the artifacts dir for manual merge into package.json.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const srcDir = typeof args.flags.src === 'string' ? String(args.flags.src) : 'src';
    const distDir = typeof args.flags.dist === 'string' ? String(args.flags.dist) : 'dist';
    const jsFirst = args.flags['js-first'] === true;
    const printOnly = args.flags.print === true;
    const extraConditions = parseList(args.flags.conditions);
    const deprecated = parseList(args.flags.deprecate).map((s) => (s.startsWith('.') ? s : `./${s}`));
    const root = ctx.config.root;
    const absSrc = path.resolve(root, srcDir);
    const files: string[] = [];
    await walk(absSrc, files, 0);
    const rels = files.map((f) => path.relative(absSrc, f).replaceAll('\\', '/')).sort();

    const relToSub = (rel: string): string => `./${rel.replace(CODE_EXT, '')}`;
    const entryFor = (rel: string): Record<string, string> => {
      const sub = relToSub(rel);
      const js = `./${distDir}/${sub.slice(2)}.js`;
      const dts = `./${distDir}/${sub.slice(2)}.d.ts`;
      const core: Record<string, string> = { types: dts };
      for (const c of extraConditions) core[c] = js;
      core['import'] = js;
      core['require'] = js;
      if (jsFirst) { // conditions: order still records every key, but import/require come first
        const ordered: Record<string, string> = { import: js, require: js };
        for (const [k, v] of Object.entries(core)) if (k !== 'import' && k !== 'require') ordered[k] = v;
        return ordered;
      }
      return core;
    };

    const entries: Record<string, unknown> = {};
    const deprecations: string[] = [];
    for (const rel of rels) {
      let sub = relToSub(rel);
      if (sub.endsWith('/index')) sub = sub.slice(0, -'/index'.length); // directory-index sugar
      if (sub === './index') sub = '.';
      const isDeprecated = deprecated.includes(sub);
      const entry: Record<string, unknown> = entryFor(rel);
      if (isDeprecated) {
        entry['deprecated'] = `subpath ${sub} is deprecated — import the root entry instead`;
        deprecations.push(sub);
      }
      entries[sub] = entry;
    }
    const ordered: Record<string, unknown> = {};
    if ('.' in entries) ordered['.'] = entries['.'];
    for (const k of Object.keys(entries).filter((k) => k !== '.' && !deprecations.includes(k)).sort()) ordered[k] = entries[k];
    for (const k of deprecations.slice().sort()) ordered[k] = entries[k];

    const doc = {
      generatedAt: new Date().toISOString(),
      sourceDir: srcDir,
      distDir,
      typesFirst: !jsFirst,
      note: 'review, then merge into package.json "exports" by hand — ta exports never edits package.json',
      exports: ordered,
    };
    const json = `${JSON.stringify(doc, null, 2)}\n`;

    if (printOnly) {
      ctx.log.info(json.trimEnd());
    } else {
      const outPath = path.resolve(root, ctx.config.artifactsDir, 'exports-map.json');
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, json, 'utf8');
      ctx.log.info(`exports: wrote ${path.relative(root, outPath)} — ${Object.keys(ordered).length} subpath(s)`);
    }
    const rows = Object.keys(ordered).slice(0, 30).map((sub) => ({
      subpath: sub,
      types: String((ordered[sub] as Record<string, unknown>)['types'] ?? '-'),
      deprecated: deprecations.includes(sub) ? 'yes' : 'no',
    }));
    if (rows.length > 0) ctx.log.table(rows);
    if (deprecations.length > 0) ctx.log.warn(`exports: deprecated subpaths wrapped: ${deprecations.join(', ')} (deprecation)`);
    if (rels.length === 0) {
      ctx.log.warn(`exports: no source files under ${srcDir} — an explicitly empty map was emitted (documented empty)`);
      return 0;
    }
    ctx.log.info(`exports: types-first=${!jsFirst}, conditions=[types,${extraConditions.join(',')},import,require] (subpaths: ${rels.length})`);
    return 0;
  },
};

const m: Module = {
  id: 'swap-exports-map',
  name: 'Exports Map',
  category: 'swap',
  description: 'Generates the ported package.json exports map (ta exports): one subpath per source entry, types-first condition ordering, index sugar, and deprecation wrappers, written to .ta/exports-map.json for manual merge.',
  keywords: ['exports', 'package-json', 'subpaths', 'conditions', 'deprecation'],
  features: [
    { id: 'swap-exports-map:subpaths', name: 'Subpaths', description: 'Every source entry file becomes one exports subpath (index files collapse to their directory subpath, the root index maps to ".").', kind: 'generator' },
    { id: 'swap-exports-map:conditions', name: 'Conditions', description: 'Each entry carries types/import/require conditions plus any --conditions names (e.g. node), pointing at the dist output.', kind: 'generator' },
    { id: 'swap-exports-map:types-first', name: 'Types first', description: 'Condition keys are ordered types-first so type resolution never depends on the runtime condition; --js-first flips the order for consumers that need it.', kind: 'policy' },
    { id: 'swap-exports-map:deprecation', name: 'Deprecation', description: 'Subpaths listed in --deprecate are wrapped with a deprecated condition and sorted last so they are visually and resolvably distinguishable.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(exportsCommand);
  },
};

export default m;
