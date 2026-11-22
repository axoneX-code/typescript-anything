import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-npm-adapter — `ta pm` parses package-lock.json (the v3 `packages` map
 * with its root "" entry), expands the package.json script map with the npm
 * pre/post lifecycle partners, resolves workspace packages, and audits
 * publish readiness. A JSON summary is recorded to .ta/pm-npm.json.
 */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readJsonFile(file: string): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isPlainRecord(v) ? v : null;
  } catch {
    return null; // unreadable or unparsable — callers report the situation
  }
}

interface NpmFacts {
  lockfileVersion: number | null;
  lockPackages: number;
  rootDeps: number;
  workspaces: string[];
  linkedPackages: number;
  scripts: Record<string, string>;
  lifecycleChains: string[];
  isPrivate: boolean;
  filesField: string[] | null;
  publishScripts: string[];
  hasRepository: boolean;
}

async function collectNpmFacts(root: string): Promise<NpmFacts> {
  const facts: NpmFacts = {
    lockfileVersion: null, lockPackages: 0, rootDeps: 0, workspaces: [], linkedPackages: 0,
    scripts: {}, lifecycleChains: [], isPrivate: false, filesField: null, publishScripts: [], hasRepository: false,
  };
  const lock = await readJsonFile(path.join(root, 'package-lock.json'));
  if (lock !== null && isPlainRecord(lock.packages)) {
    facts.lockfileVersion = typeof lock.lockfileVersion === 'number' ? lock.lockfileVersion : null;
    for (const [key, value] of Object.entries(lock.packages)) {
      if (key === '') continue;
      if (!key.startsWith('node_modules')) facts.workspaces.push(key); // v3 stores workspace roots as relative dirs
      if (isPlainRecord(value) && value.link === true) facts.linkedPackages++; // link:true marks workspace symlinks
    }
    facts.lockPackages = Object.keys(lock.packages).length;
    const rootEntry: unknown = lock.packages[''];
    if (isPlainRecord(rootEntry) && isPlainRecord(rootEntry.dependencies)) {
      facts.rootDeps = Object.keys(rootEntry.dependencies).length;
    }
  }
  const pkg = await readJsonFile(path.join(root, 'package.json'));
  if (pkg !== null) {
    if (isPlainRecord(pkg.scripts)) {
      for (const [name, value] of Object.entries(pkg.scripts)) {
        if (typeof value === 'string') facts.scripts[name] = value;
      }
      facts.lifecycleChains = Object.keys(facts.scripts).filter(
        (n) => facts.scripts[`pre${n}`] !== undefined || facts.scripts[`post${n}`] !== undefined,
      );
    }
    facts.isPrivate = pkg.private === true;
    if (Array.isArray(pkg.files)) facts.filesField = pkg.files.filter((f): f is string => typeof f === 'string');
    facts.publishScripts = ['prepublishOnly', 'prepack', 'prepare', 'postpublish']
      .filter((s) => facts.scripts[s] !== undefined);
    facts.hasRepository = typeof pkg.repository === 'string' || isPlainRecord(pkg.repository);
  }
  return facts;
}

const pmCommand: CommandSpec = {
  name: 'pm',
  summary: 'npm-side summary: package-lock.json v3 parse, script map, workspaces, publish prep.',
  usage: 'ta pm [--json]',
  description: 'Parses package-lock.json (v3 packages map + root "" entry), expands the npm script map with pre/post partners, lists workspace packages, audits publish readiness, and records the summary to .ta/pm-npm.json.',
  run: async (args, ctx) => {
    const facts = await collectNpmFacts(ctx.config.root);
    const record = { tool: 'npm', ...facts, generatedAt: new Date().toISOString() };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-npm.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify(record, null, 2) + '\n');
      return 0;
    }
    ctx.log.table([
      { metric: 'lockfileVersion', value: String(facts.lockfileVersion ?? 'none') },
      { metric: 'lock packages', value: facts.lockPackages },
      { metric: 'root deps (lock)', value: facts.rootDeps },
      { metric: 'workspace packages', value: facts.workspaces.length },
      { metric: 'linked (link:true)', value: facts.linkedPackages },
      { metric: 'scripts', value: Object.keys(facts.scripts).length },
    ]);
    for (const [name, cmd] of Object.entries(facts.scripts)) {
      const partners = facts.lifecycleChains.includes(name) ? ' (pre/post partners exist)' : '';
      ctx.log.info(`npm run ${name}${partners}: ${cmd}`);
    }
    if (facts.workspaces.length > 0) ctx.log.info(`workspaces: ${facts.workspaces.join(', ')}`);
    ctx.log.info(`publish prep: private=${facts.isPrivate}, files=${facts.filesField ? facts.filesField.join(',') : 'unfiltered'}, publishScripts=${facts.publishScripts.join(',') || 'none'}, repository=${facts.hasRepository}`);
    ctx.log.info(`recorded npm summary to ${outPath}`);
    return 0;
  },
};

const npmAnalyzer: Analyzer = {
  id: 'pm-npm-adapter',
  name: 'npm adapter',
  description: 'Findings on package-lock.json format, script coverage, workspaces, and publish readiness.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const facts = await collectNpmFacts(ctx.projectRoot);
    if (facts.lockfileVersion === null) {
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package-lock.json', message: 'no parsable package-lock.json — commit one for reproducible npm ci installs', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package-lock.json', message: `lockfileVersion ${facts.lockfileVersion}: ${facts.lockPackages} packages, root pins ${facts.rootDeps} dependencies, ${facts.linkedPackages} link:true entries`, severity: 'info' });
      if (facts.lockfileVersion < 3) {
        findings.push({ analyzer: 'pm-npm-adapter', file: 'package-lock.json', message: `lockfileVersion ${facts.lockfileVersion} is the legacy format — npm 7+ writes v3 with the packages map; regenerate with a current npm`, severity: 'warn' });
      }
    }
    if (facts.scripts.test === undefined) {
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package.json', message: 'no test script in package.json — npm test exits with an error', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package.json', message: `scripts: ${Object.keys(facts.scripts).length} declared${facts.lifecycleChains.length ? `, ${facts.lifecycleChains.length} with pre/post partners (${facts.lifecycleChains.slice(0, 5).join(', ')})` : ''}`, severity: 'info' });
    }
    if (facts.workspaces.length > 0) {
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package-lock.json', message: `${facts.workspaces.length} workspace package(s) locked as relative paths: ${facts.workspaces.slice(0, 10).join(', ')}`, severity: 'info' });
    }
    if (!facts.isPrivate) {
      const gaps: string[] = [];
      if (facts.filesField === null) gaps.push('no files allowlist');
      if (facts.publishScripts.length === 0) gaps.push('no prepublishOnly/prepack hook');
      if (!facts.hasRepository) gaps.push('no repository field');
      findings.push({ analyzer: 'pm-npm-adapter', file: 'package.json', message: `publish prep${gaps.length ? ` gaps: ${gaps.join('; ')}` : ' looks ready'}${facts.filesField ? ` (files: ${facts.filesField.join(',')})` : ''}`, severity: gaps.length ? 'warn' : 'info' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-npm-adapter',
  name: 'npm',
  category: 'pm',
  description: 'Parses package-lock.json v3, maps npm scripts with their pre/post lifecycle partners, resolves workspaces, and audits publish prep via `ta pm` and `ta analyze` findings.',
  keywords: ['npm', 'package-lock', 'workspaces', 'scripts', 'publish'],
  features: [
    { id: 'pm-npm-adapter:lockfile-parse', name: 'Lockfile parse', description: 'Reads lockfileVersion and the v3 packages map: package count, root "" dependency pins, and link:true workspace symlinks.', kind: 'adapter' },
    { id: 'pm-npm-adapter:scripts-map', name: 'Scripts map', description: 'Builds the package.json script map and flags every script whose pre*/post* lifecycle partners exist in npm\'s implicit chain.', kind: 'utility' },
    { id: 'pm-npm-adapter:workspaces', name: 'Workspaces', description: 'Lists workspace package roots locked as relative (non node_modules) paths in the packages map.', kind: 'detector' },
    { id: 'pm-npm-adapter:publish-prep', name: 'Publish prep', description: 'Audits publish readiness: private flag, files allowlist, prepublishOnly/prepack hooks, and repository field.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerCommand(pmCommand);
    ctx.registerAnalyzer(npmAnalyzer);
  },
};

export default m;
