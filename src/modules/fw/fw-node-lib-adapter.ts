import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-node-lib-adapter — plain Node library publish policy: package.json
 * `exports` map validation (subpath keys, default condition, types entry),
 * engines.node range audit, dual CJS/ESM condition checks, and a source
 * scan counting @deprecated markers on exported symbols.
 */

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

async function readPackageJson(root: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function conditionKeys(entry: unknown): string[] {
  const rec = asRecord(entry);
  if (rec) return Object.keys(rec);
  return [];
}

const analyzer: Analyzer = {
  id: 'fw-node-lib-adapter',
  name: 'Node Lib',
  description: 'Exports-map policy, engines audit, dual CJS/ESM checks and @deprecated surface counts for a ported plain Node library.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readPackageJson(ctx.projectRoot);
    if (!pkg) {
      findings.push({
        analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'warn',
        message: 'no readable package.json at the project root — exports policy, engines and dual-format checks cannot run',
      });
    } else {
      const exportsField = asRecord(pkg.exports);
      if (exportsField) {
        const dotEntry = exportsField['.'];
        const subpaths = Object.keys(exportsField).filter((k) => k !== '.');
        const badKeys = Object.keys(exportsField).filter((k) => k !== '.' && !k.startsWith('./'));
        if (badKeys.length > 0) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'error',
            message: `exports policy: keys ${badKeys.join(', ')} do not start with "./" — Node rejects subpath keys that lack the ./ prefix`,
          });
        }
        const noDefault = Object.keys(exportsField).filter((k) => {
          const v = exportsField[k];
          return asRecord(v) !== null && !('default' in (v as Record<string, unknown>));
        });
        if (noDefault.length > 0) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'warn',
            message: `exports policy: entry/entries ${noDefault.join(', ')} define conditions but no "default" — foreign runtimes and non-Node bundlers cannot resolve them`,
          });
        }
        const hasTypes = conditionKeys(dotEntry).includes('types') || conditionKeys(exportsField['.']).includes('types');
        if (!hasTypes && ctx.files.some((f) => f.isTypescript)) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
            message: 'exports policy: the "." entry has no "types" condition — add "types" (before "default") so tsc resolves the ported .d.ts instead of guessing',
          });
        }
        const main = typeof pkg.main === 'string' ? pkg.main : null;
        const dotDefault = conditionKeys(dotEntry).includes('default') ? String((dotEntry as Record<string, unknown>).default) : null;
        if (main && dotDefault && main !== dotDefault) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
            message: `exports policy: main (${main}) and exports["."].default (${dotDefault}) disagree — modern Node prefers exports, legacy tooling prefers main; keep them aligned`,
          });
        }
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
          message: `exports policy: "." entry${subpaths.length > 0 ? ` plus ${subpaths.length} subpath(s)` : ''} with conditions [${[...new Set([...conditionKeys(dotEntry), ...subpaths.flatMap((k) => conditionKeys(exportsField[k]))])].join(', ')}]`,
        });
      } else {
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
          message: 'exports policy: no "exports" map — legacy main-only resolution is fine, but an exports map locks down deep imports',
        });
      }
      const engines = asRecord(pkg.engines);
      const nodeRange = engines && typeof engines.node === 'string' ? engines.node : null;
      if (!nodeRange) {
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
          message: 'engines: no engines.node range — declare the supported Node range so consumers (and npm with engine-strict) can rely on it',
        });
      } else {
        if (nodeRange.includes('||')) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
            message: `engines: OR-composed range "${nodeRange}" — every published ESM/CJS artifact must actually load on each branch`,
          });
        }
        if (/^\s*\d+\.\d+\.\d+\s*$/.test(nodeRange)) {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'warn',
            message: `engines: exact version pin "${nodeRange}" — publish a range (>=, ^) instead of a single Node version`,
          });
        } else {
          findings.push({
            analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
            message: `engines: engines.node = "${nodeRange}"`,
          });
        }
      }
      const conditions = new Set<string>();
      const exportsRec = asRecord(pkg.exports);
      if (exportsRec) for (const k of Object.keys(exportsRec)) for (const c of conditionKeys(exportsRec[k])) conditions.add(c);
      const typeModule = pkg.type === 'module';
      if (conditions.has('import') && conditions.has('require')) {
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
          message: `dual cjs/esm: both "import" and "require" conditions published — verify each points at ${typeModule ? '.js (ESM) and .cjs respectively' : '.mjs and .cjs/js respectively'}`,
        });
      } else if (conditions.has('import') && !typeModule) {
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'warn',
          message: 'dual cjs/esm: only an "import" condition while package type is commonjs — require() consumers get the raw ESM file and throw ERR_REQUIRE_ESM; add a "require" condition or set type: module',
        });
      } else if (conditions.has('require') && !conditions.has('import')) {
        findings.push({
          analyzer: 'fw-node-lib-adapter', file: 'package.json', severity: 'info',
          message: 'dual cjs/esm: only a "require" condition — ESM consumers fall back to "default"; add an "import" condition when you publish ESM artifacts',
        });
      }
    }
    let deprecatedTotal = 0;
    const deprecatedByFile: [string, number][] = [];
    for (const f of ctx.files) {
      if (!['ts', 'tsx', 'js', 'jsx'].includes(f.ext) || typeof f.text !== 'string') continue;
      const count = (f.text.match(/@deprecated\b/g) ?? []).length;
      if (count > 0) {
        deprecatedTotal += count;
        deprecatedByFile.push([f.path, count]);
      }
    }
    if (deprecatedTotal > 0) {
      const top = deprecatedByFile.sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, c]) => `${p} (${c})`).join(', ');
      findings.push({
        analyzer: 'fw-node-lib-adapter', file: 'src/index.ts', severity: 'info',
        message: `deprecate: ${deprecatedTotal} @deprecated marker(s) across ${deprecatedByFile.length} file(s) — heaviest: ${top}; keep them JSDoc-typed so the port preserves the deprecation surface`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-node-lib-adapter',
  name: 'Node Lib',
  category: 'fw',
  description:
    'Enforces a plain Node library publish policy: exports-map shape, engines range, dual CJS/ESM conditions, and the @deprecated symbol surface.',
  keywords: ['node', 'library', 'exports', 'engines', 'esm', 'cjs'],
  features: [
    { id: 'fw-node-lib-adapter:exports-policy', name: 'Exports policy', description: 'Validates package.json exports keys (./ prefix), missing default and types conditions, and main/exports["."] drift.', kind: 'policy' },
    { id: 'fw-node-lib-adapter:engines', name: 'Engines', description: 'Audits engines.node for exact-version pins, OR-composed ranges, and absence, with concrete publish advice.', kind: 'policy' },
    { id: 'fw-node-lib-adapter:dual-publish', name: 'Dual cjs/esm', description: 'Checks import/require condition coverage against the package type and warns on require-only or import-only publication.', kind: 'policy' },
    { id: 'fw-node-lib-adapter:deprecate', name: 'Deprecate', description: 'Counts @deprecated JSDoc markers per file and totals the deprecation surface that the TS port must preserve.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-node-lib-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
