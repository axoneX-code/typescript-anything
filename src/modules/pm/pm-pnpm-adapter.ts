import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-pnpm-adapter — `ta pnpm` parses pnpm-lock.yaml (lockfileVersion,
 * root importer specifiers, packages section) with no YAML dependency,
 * classifies workspace:/link:/catalog: protocol specifiers, derives pnpm
 * --filter plans, and turns .npmrc hoisting settings into notes.
 */

function stripQuotes(v: string): string {
  return (v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')) ? v.slice(1, -1) : v;
}

interface PnpmLock {
  lockfileVersion: string | null;
  rootSpecifiers: Record<string, string>;
  importers: string[];
  protocolSpecs: string[];
  lockPackages: number;
  devPackages: number;
}

/** Line-based extraction of the pnpm-lock.yaml facts we actually consume. */
function parsePnpmLock(text: string): PnpmLock {
  const out: PnpmLock = { lockfileVersion: null, rootSpecifiers: {}, importers: [], protocolSpecs: [], lockPackages: 0, devPackages: 0 };
  let section: 'none' | 'importers' | 'packages' = 'none';
  let inRootImporter = false;
  let depSection = false;
  let currentSpec = '';
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    if (indent === 0) {
      inRootImporter = false; depSection = false;
      if (line === 'importers:') { section = 'importers'; continue; }
      if (line === 'packages:') { section = 'packages'; continue; }
      section = 'none';
      const lv = /^lockfileVersion:\s*'?([^'\s]+)'?/.exec(line);
      if (lv) out.lockfileVersion = lv[1] ?? null;
      continue;
    }
    if (section === 'importers') {
      if (indent === 2 && line.endsWith(':')) {
        const name = stripQuotes(line.slice(0, -1));
        out.importers.push(name); inRootImporter = name === '.'; depSection = false;
      } else if (indent === 4 && (line === 'dependencies:' || line === 'devDependencies:')) {
        depSection = true; // dependency sections of any importer are scanned
      } else if (depSection && indent === 6 && line.endsWith(':')) {
        currentSpec = stripQuotes(line.slice(0, -1));
      } else if (depSection && indent === 8 && currentSpec) {
        const sp = /^specifier:\s*(.+)$/.exec(line);
        if (sp) {
          const value = stripQuotes(sp[1] ?? '');
          if (inRootImporter) out.rootSpecifiers[currentSpec] = value; // only '.' mirrors package.json
          if (/^(workspace|link|catalog):/.test(value)) out.protocolSpecs.push(`${currentSpec}@${value}`);
        }
      }
    } else if (section === 'packages' && indent === 2 && line.endsWith(':')) {
      out.lockPackages++;
      currentSpec = stripQuotes(line.slice(0, -1)); // e.g. foo@1.2.3
    } else if (section === 'packages' && indent === 4 && line === 'dev: true') {
      out.devPackages++;
    }
  }
  return out;
}

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

function parseNpmrc(text: string | null): Record<string, string> {
  const cfg: Record<string, string> = {};
  if (text === null) return cfg;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    if (eq > 0) cfg[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return cfg;
}

interface PnpmFacts {
  lock: PnpmLock | null;
  npmrc: Record<string, string>;
  packageManager: string | null; // package.json packageManager pin, when present
}

async function collectPnpmFacts(root: string): Promise<PnpmFacts> {
  const lockText = await readText(path.join(root, 'pnpm-lock.yaml'));
  let packageManager: string | null = null;
  try {
    const pkg: unknown = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg === 'object' && pkg !== null && typeof (pkg as Record<string, unknown>).packageManager === 'string') {
      packageManager = (pkg as Record<string, unknown>).packageManager as string;
    }
  } catch { /* no package.json — pnpm-lock.yaml can still exist */ }
  return { lock: lockText === null ? null : parsePnpmLock(lockText), npmrc: parseNpmrc(await readText(path.join(root, '.npmrc'))), packageManager };
}

function filterPlans(facts: PnpmFacts): string[] {
  const workspaces = facts.lock ? facts.lock.importers.filter((i) => i !== '.') : [];
  if (workspaces.length === 0) return ['pnpm --filter . run test'];
  return workspaces.map((ws) => `pnpm --filter ./${ws}... run test`);
}

function hoistingNotes(npmrc: Record<string, string>): string[] {
  const notes: string[] = [];
  if (npmrc['node-linker'] === 'hoisted') notes.push('node-linker=hoisted installs a flat tree like npm — pnpm strict isolation is off');
  if (npmrc['shamefully-hoist'] === 'true') notes.push('shamefully-hoist=true symlinks everything to root — undeclared (phantom) dependencies will resolve');
  if (npmrc['public-hoist-pattern'] === '*' || npmrc['public-hoist-pattern'] === '["*"]') notes.push('public-hoist-pattern=* hoists all packages — expect phantom dependency drift');
  if (notes.length === 0) notes.push('default isolated node_modules: undeclared dependencies fail to resolve (the pnpm guarantee)');
  return notes;
}

const pnpmCommand: CommandSpec = {
  name: 'pnpm',
  summary: 'pnpm-side summary: lockfile parse, workspace protocol, filter plans, hoisting notes.',
  usage: 'ta pnpm [--json]',
  description: 'Parses pnpm-lock.yaml (lockfileVersion, importers, packages), flags workspace:/link:/catalog: specifiers, derives pnpm --filter plans per workspace, and turns .npmrc hoisting settings into notes; records .ta/pm-pnpm.json.',
  run: async (args, ctx) => {
    const facts = await collectPnpmFacts(ctx.config.root);
    const plans = filterPlans(facts);
    const notes = hoistingNotes(facts.npmrc);
    const record = {
      tool: 'pnpm', lockfileVersion: facts.lock?.lockfileVersion ?? null, importers: facts.lock?.importers ?? [],
      rootSpecifiers: facts.lock?.rootSpecifiers ?? {}, protocolSpecs: facts.lock?.protocolSpecs ?? [],
      lockPackages: facts.lock?.lockPackages ?? 0, devPackages: facts.lock?.devPackages ?? 0,
      npmrc: facts.npmrc, packageManager: facts.packageManager, filterPlans: plans,
      hoistingNotes: notes, generatedAt: new Date().toISOString(),
    };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-pnpm.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'lockfileVersion', value: facts.lock?.lockfileVersion ?? 'none' },
      { metric: 'importers / root specs', value: `${facts.lock?.importers.length ?? 0} / ${Object.keys(facts.lock?.rootSpecifiers ?? {}).length}` },
      { metric: 'workspace protocol specs', value: facts.lock?.protocolSpecs.length ?? 0 },
      { metric: 'lock packages', value: facts.lock?.lockPackages ?? 0 },
      { metric: 'packageManager', value: facts.packageManager ?? 'unset' },
    ]);
    for (const plan of plans) ctx.log.info(`filter plan: ${plan}`);
    for (const note of notes) ctx.log.info(`hoisting: ${note}`);
    ctx.log.info(`recorded pnpm summary to ${outPath}`);
    return 0;
  },
};

const pnpmAnalyzer: Analyzer = {
  id: 'pm-pnpm-adapter',
  name: 'pnpm adapter',
  description: 'Findings on pnpm-lock.yaml presence/format, workspace protocol specifiers, and hoisting configuration.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const facts = await collectPnpmFacts(ctx.projectRoot);
    const pnpmEvidence = facts.packageManager?.startsWith('pnpm@') === true || Object.keys(facts.npmrc).length > 0;
    if (facts.lock === null) {
      findings.push({ analyzer: 'pm-pnpm-adapter', file: 'pnpm-lock.yaml', message: pnpmEvidence ? 'pnpm evidenced (.npmrc/packageManager) but pnpm-lock.yaml is missing — run pnpm install and commit it' : 'no pnpm-lock.yaml — pnpm projects should commit one for frozen installs', severity: pnpmEvidence ? 'warn' : 'info' });
    } else {
      findings.push({ analyzer: 'pm-pnpm-adapter', file: 'pnpm-lock.yaml', message: `lockfileVersion ${facts.lock.lockfileVersion}: ${facts.lock.importers.length} importer(s), ${facts.lock.lockPackages} packages, ${facts.lock.devPackages} dev-only`, severity: 'info' });
      if (facts.lock.protocolSpecs.length > 0) {
        findings.push({ analyzer: 'pm-pnpm-adapter', file: 'pnpm-lock.yaml', message: `${facts.lock.protocolSpecs.length} specifier(s) use the workspace/link/catalog protocol: ${facts.lock.protocolSpecs.slice(0, 10).join(', ')} — these never resolve from a registry`, severity: 'info' });
      }
    }
    for (const note of hoistingNotes(facts.npmrc)) {
      if (note.startsWith('default')) continue;
      findings.push({ analyzer: 'pm-pnpm-adapter', file: '.npmrc', message: `hoisting: ${note}`, severity: 'warn' });
    }
    if (facts.packageManager !== null && !facts.packageManager.startsWith('pnpm@')) {
      findings.push({ analyzer: 'pm-pnpm-adapter', file: 'package.json', message: `packageManager is ${facts.packageManager} but a pnpm-lock.yaml is present — pin the pnpm side or drop the lockfile`, severity: 'warn' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-pnpm-adapter',
  name: 'pnpm',
  category: 'pm',
  description: 'Parses pnpm-lock.yaml without a YAML dependency, tracks workspace protocol specifiers, derives pnpm --filter plans, and audits .npmrc hoisting settings via `ta pnpm` and `ta analyze`.',
  keywords: ['pnpm', 'lockfile', 'workspaces', 'filters', 'hoisting'],
  features: [
    { id: 'pm-pnpm-adapter:lockfile-parse', name: 'Lockfile parse', description: 'Line-based extraction of lockfileVersion, root importer specifiers, importer paths, and packages/dev package counts from pnpm-lock.yaml.', kind: 'adapter' },
    { id: 'pm-pnpm-adapter:workspace-protocol', name: 'Workspace protocol', description: 'Classifies every root specifier pinned via workspace:, link:, or catalog: — the entries that never resolve from a registry.', kind: 'detector' },
    { id: 'pm-pnpm-adapter:filter-plan', name: 'Filter plan', description: 'Derives one `pnpm --filter ./<workspace>... run test` plan per non-root importer (plus the root fallback) for recursive workspace runs.', kind: 'generator' },
    { id: 'pm-pnpm-adapter:hoisting-notes', name: 'Hoisting notes', description: 'Reads .npmrc for node-linker=hoisted, shamefully-hoist, and public-hoist-pattern and explains the phantom-dependency consequences of each.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(pnpmCommand);
    ctx.registerAnalyzer(pnpmAnalyzer);
  },
};

export default m;
