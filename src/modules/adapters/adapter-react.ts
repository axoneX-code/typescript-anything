import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, isPlainObject, readJson, walkFiles } from '../../util.js';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module, SourceFile } from '../../types.js';

const JSX_EXTS = new Set(['jsx', 'tsx']);
const REACT_IMPORT_RE = /(?:from\s+['"]react['"]|require\(\s*['"]react['"]\s*\))/;

function depMap(pkg: Record<string, unknown> | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!pkg) return out;
  for (const key of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
    const v = pkg[key];
    if (isPlainObject(v)) Object.assign(out, v);
  }
  return out;
}

interface ReactStats {
  reactDep: string | null;
  jsxFiles: number;
  jsxOnly: number;
  tsxFiles: number;
  importers: number;
}

function statsFor(files: readonly SourceFile[], deps: Record<string, unknown>): ReactStats {
  const jsx = files.filter((f) => JSX_EXTS.has(f.ext));
  return {
    reactDep: 'react' in deps && typeof deps.react === 'string' ? deps.react : 'react' in deps ? '*' : null,
    jsxFiles: jsx.length,
    jsxOnly: jsx.filter((f) => f.ext === 'jsx').length,
    tsxFiles: jsx.filter((f) => f.ext === 'tsx').length,
    importers: files.filter((f) => f.text && REACT_IMPORT_RE.test(f.text)).length,
  };
}

const analyzer: Analyzer = {
  id: 'adapter-react',
  name: 'React Adapter',
  description: 'Detects React projects via the react dependency, JSX file counts, and react import sites, with tsconfig allowJs/jsx notes.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    const stats = statsFor(ctx.files, depMap(pkg));
    if (stats.reactDep || stats.jsxFiles > 0 || stats.importers > 0) {
      findings.push({
        analyzer: 'adapter-react',
        file: 'package.json',
        message: `react detected${stats.reactDep ? ` (${stats.reactDep})` : ''}: ${stats.jsxFiles} JSX file(s) (.jsx ${stats.jsxOnly}, .tsx ${stats.tsxFiles}), ${stats.importers} file(s) importing react`,
        severity: 'info',
      });
    }
    if (stats.jsxFiles > 0 && !stats.reactDep) {
      findings.push({
        analyzer: 'adapter-react',
        file: 'package.json',
        message: `${stats.jsxFiles} JSX file(s) present but react is not declared in package.json deps — confirm the framework before porting`,
        severity: 'warn',
      });
    }
    if (stats.jsxFiles > 0) {
      findings.push({
        analyzer: 'adapter-react',
        file: 'tsconfig.json',
        message: `set compilerOptions.jsx = "preserve" so tsc type-checks the ${stats.jsxFiles} JSX file(s) without rewriting what the bundler owns`,
        severity: 'info',
      });
    }
    if (stats.jsxOnly > 0) {
      findings.push({
        analyzer: 'adapter-react',
        file: 'tsconfig.json',
        message: `${stats.jsxOnly} .jsx file(s) remain — tsconfig needs allowJs (alongside jsx: "preserve") until the JS→TS port completes`,
        severity: 'info',
      });
    }
    return findings;
  },
};

const emitReactNotes: CommandSpec = {
  name: 'emit-react-notes',
  summary: 'Write .ta/react.md with react detection stats and tsconfig allowJs/jsx preserve notes.',
  description:
    'Walks the project, counts JSX/TSX files and react importers, and emits a notes document covering the jsx preserve + allowJs configuration and a suggested port order. Refuses to overwrite an existing .ta/react.md without --force.',
  usage: 'ta emit-react-notes [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.ta', 'react.md');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.ta/react.md already exists — pass --force to overwrite');
      return 2;
    }
    const files = await walkFiles(root);
    const pkg = await readJson(path.join(root, 'package.json'));
    const s = statsFor(files, depMap(pkg));
    const lines: string[] = [
      '# React migration notes — typescript-anything',
      '',
      `- react dependency: ${s.reactDep ? `\`${s.reactDep}\` (package.json)` : '_not declared_'}`,
      `- JSX files: ${s.jsxFiles} (.jsx ${s.jsxOnly}, .tsx ${s.tsxFiles})`,
      `- files importing react: ${s.importers}`,
      '',
      '## tsconfig notes',
      '',
      '- `compilerOptions.jsx`: `"preserve"` — tsc type-checks JSX without transforming it',
      `- \`allowJs\`: ${s.jsxOnly > 0 ? '`true` while .jsx files remain; drop it when the port completes' : '`false` is safe — no plain .jsx files remain'}`,
      '',
      '## suggested port order',
      '',
      '1. rename `.jsx` → `.tsx` one directory at a time (keep allowJs on)',
      '2. keep `jsx: "preserve"`; bundlers own the transform',
      '3. record evidence with `ta record` before each rename, replay after',
      '',
    ];
    await atomicWrite(out, lines.join('\n'));
    ctx.log.info(`wrote .ta/react.md (${s.jsxFiles} JSX file(s), ${s.importers} react importer(s))`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-react',
  name: 'React Adapter',
  category: 'adapters',
  description: 'Detects React projects (dependency, JSX files, react imports) and emits tsconfig allowJs/jsx preserve notes.',
  keywords: ['react', 'jsx', 'tsx', 'allowjs', 'jsx-preserve'],
  features: [
    { id: 'adapter-react:react-detect', name: 'React detect', description: 'Detection combines the react dependency (any dep section) with react import/require sites in scanned source files.', kind: 'detector' },
    { id: 'adapter-react:jsx-count', name: 'JSX count', description: 'Counts .jsx and .tsx files separately, and flags JSX presence without a declared react dependency as a warn finding.', kind: 'analyzer' },
    { id: 'adapter-react:jsx-config-note', name: 'JSX config note', description: 'Findings prescribe compilerOptions.jsx "preserve" for JSX projects and allowJs while plain .jsx files remain.', kind: 'analyzer' },
    { id: 'adapter-react:notes-emit', name: 'Notes emit', description: 'ta emit-react-notes writes .ta/react.md with live detection stats, tsconfig notes, and a suggested port order; refuses overwrite without --force.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
    ctx.registerCommand(emitReactNotes);
  },
};

export default m;
