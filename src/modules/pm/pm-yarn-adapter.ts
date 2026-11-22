import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-yarn-adapter — `ta yarn` parses classic (v1) yarn.lock header blocks,
 * detects Yarn Berry (.yarnrc.yml / .yarn/ / packageManager major >= 2),
 * reads package.json resolutions overrides, and checks Berry constraint
 * sources (constraints.pro / yarn.config.cjs).
 */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

/** Dependency name from a `name@range` lockfile header segment (scope-safe). */
function nameOf(segment: string): string {
  return segment.startsWith('@') ? segment.slice(0, segment.lastIndexOf('@')) : segment.slice(0, segment.indexOf('@'));
}

interface YarnBlock {
  key: string;
  names: string[];
  version: string | null;
  resolved: string | null;
  integrity: boolean;
  deps: Record<string, string>;
}

function parseYarnV1Lock(text: string): YarnBlock[] {
  const blocks: YarnBlock[] = [];
  let current: YarnBlock | null = null;
  let inDeps = false;
  for (const raw of text.split('\n')) {
    if (raw.trim() === '' || raw.startsWith('#')) { inDeps = false; continue; }
    if (!raw.startsWith(' ') && raw.endsWith(':')) {
      const key = raw.slice(0, -1);
      current = { key, names: key.split(',').map((s) => nameOf(s.trim())).filter((n) => n !== ''), version: null, resolved: null, integrity: false, deps: {} };
      blocks.push(current);
      inDeps = false;
      continue;
    }
    if (current === null) continue;
    const line = raw.trim();
    if (line === 'dependencies:') { inDeps = true; continue; }
    if (inDeps) {
      const m = /^"?([^"\s]+)"?\s+"?([^"]+)"?$/.exec(line);
      if (m && m[1] && m[2]) current.deps[m[1]] = m[2];
    } else {
      const vm = /^version\s+"?([^"]+)"?$/.exec(line);
      if (vm) current.version = vm[1] ?? null;
      const rm = /^resolved\s+"?([^"]+)"?$/.exec(line);
      if (rm) current.resolved = rm[1] ?? null;
      if (/^integrity\s/.test(line)) current.integrity = true;
    }
  }
  return blocks;
}

type YarnFlavor = 'none' | 'classic' | 'berry';

interface YarnFacts {
  flavor: YarnFlavor;
  berryEvidence: string[];
  blocks: YarnBlock[];
  resolutions: Record<string, string>;
  constraints: { file: string | null; rules: number };
  packageManager: string | null;
}

async function collectYarnFacts(root: string): Promise<YarnFacts> {
  const berryEvidence: string[] = [];
  const rcYml = await exists(path.join(root, '.yarnrc.yml'));
  if (rcYml) berryEvidence.push('.yarnrc.yml');
  const yarnDir = await exists(path.join(root, '.yarn'));
  if (yarnDir) berryEvidence.push('.yarn/');
  const lockText = await readText(path.join(root, 'yarn.lock'));
  let packageManager: string | null = null;
  let resolutions: Record<string, string> = {};
  try {
    const pkg: unknown = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8'));
    if (isPlainRecord(pkg)) {
      if (typeof pkg.packageManager === 'string') packageManager = pkg.packageManager;
      if (isPlainRecord(pkg.resolutions)) {
        for (const [k, v] of Object.entries(pkg.resolutions)) if (typeof v === 'string') resolutions[k] = v;
      }
    }
  } catch { /* no package.json — yarn.lock can still exist */ }
  const pmMajor = packageManager !== null ? /^yarn@(\d+)/.exec(packageManager) : null;
  if (pmMajor && Number(pmMajor[1]) >= 2) berryEvidence.push(`packageManager ${packageManager}`);
  const flavor: YarnFlavor = berryEvidence.length > 0 ? 'berry' : lockText !== null ? 'classic' : 'none';
  const pro = await readText(path.join(root, '.yarn', 'constraints.pro'));
  const configCjs = await readText(path.join(root, 'yarn.config.cjs'));
  const constraintText = pro !== null ? pro : configCjs;
  const rules = constraintText === null ? 0 : constraintText.split('\n').filter((l) => {
    const t = l.trim();
    return t !== '' && !t.startsWith('#') && !t.startsWith('//') && !t.startsWith('/*');
  }).length;
  return {
    flavor, berryEvidence, blocks: lockText === null ? [] : parseYarnV1Lock(lockText),
    resolutions,
    constraints: { file: pro !== null ? '.yarn/constraints.pro' : configCjs !== null ? 'yarn.config.cjs' : null, rules },
    packageManager,
  };
}

const yarnCommand: CommandSpec = {
  name: 'yarn',
  summary: 'yarn-side summary: v1 yarn.lock parse, Berry detection, resolutions, constraints.',
  usage: 'ta yarn [--json]',
  description: 'Parses classic yarn.lock header blocks (versions, resolved URLs, integrity flags), detects Yarn Berry via .yarnrc.yml/.yarn//packageManager, reads package.json resolutions, and counts Berry constraint rules; records .ta/pm-yarn.json.',
  run: async (args, ctx) => {
    const facts = await collectYarnFacts(ctx.config.root);
    const withIntegrity = facts.blocks.filter((b) => b.integrity).length;
    const record = {
      tool: 'yarn', flavor: facts.flavor, berryEvidence: facts.berryEvidence,
      packageManager: facts.packageManager, blocks: facts.blocks.length,
      withIntegrity, resolutions: facts.resolutions, constraints: facts.constraints,
      generatedAt: new Date().toISOString(),
    };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-yarn.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'flavor', value: facts.flavor },
      { metric: 'lock blocks (v1)', value: facts.blocks.length },
      { metric: 'blocks with integrity', value: withIntegrity },
      { metric: 'resolutions', value: Object.keys(facts.resolutions).length },
      { metric: 'constraint rules', value: facts.constraints.rules },
    ]);
    if (facts.flavor === 'berry') ctx.log.info(`berry evidenced by: ${facts.berryEvidence.join(', ')}`);
    if (facts.flavor === 'classic') ctx.log.info('classic yarn v1 detected (yarn.lock, no .yarnrc.yml) — resolutions are honored only with the resolutions flag');
    for (const [target, range] of Object.entries(facts.resolutions)) ctx.log.info(`resolution: ${target} -> ${range}`);
    ctx.log.info(`constraints: ${facts.constraints.file ?? 'none'} (${facts.constraints.rules} rule lines)`);
    ctx.log.info(`recorded yarn summary to ${outPath}`);
    return 0;
  },
};

const yarnAnalyzer: Analyzer = {
  id: 'pm-yarn-adapter',
  name: 'yarn adapter',
  description: 'Findings on yarn.lock format, Berry vs classic flavor, resolutions overrides, and constraint enforcement.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const facts = await collectYarnFacts(ctx.projectRoot);
    if (facts.flavor === 'none') {
      findings.push({ analyzer: 'pm-yarn-adapter', file: 'yarn.lock', message: 'no yarn.lock and no Berry markers — nothing yarn-specific to audit', severity: 'info' });
      return findings;
    }
    if (facts.flavor === 'classic') {
      const missingIntegrity = facts.blocks.filter((b) => !b.integrity && b.resolved !== null).length;
      findings.push({ analyzer: 'pm-yarn-adapter', file: 'yarn.lock', message: `classic v1 lock parsed: ${facts.blocks.length} blocks, ${missingIntegrity} without integrity metadata`, severity: 'info' });
      if (missingIntegrity > 0) findings.push({ analyzer: 'pm-yarn-adapter', file: 'yarn.lock', message: `${missingIntegrity} block(s) have a resolved URL but no integrity hash — regenerate the lock with a modern yarn to pin content addressing`, severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-yarn-adapter', file: '.yarnrc.yml', message: `Yarn Berry detected via ${facts.berryEvidence.join(', ')} — the v1 yarn.lock parser does not apply to the YAML berry lock`, severity: 'info' });
      if (facts.constraints.file === null) {
        findings.push({ analyzer: 'pm-yarn-adapter', file: '.yarn/constraints.pro', message: 'Berry monorepo without a constraints source — enforce workspace dependency rules with .yarn/constraints.pro', severity: 'warn' });
      } else {
        findings.push({ analyzer: 'pm-yarn-adapter', file: facts.constraints.file, message: `constraints source present: ${facts.constraints.rules} rule lines`, severity: 'info' });
      }
    }
    if (Object.keys(facts.resolutions).length > 0) {
      findings.push({ analyzer: 'pm-yarn-adapter', file: 'package.json', message: `${Object.keys(facts.resolutions).length} resolutions override(s): ${Object.entries(facts.resolutions).slice(0, 5).map(([k, v]) => `${k}@${v}`).join(', ')} — every override bypasses the range in dependencies`, severity: 'warn' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-yarn-adapter',
  name: 'yarn',
  category: 'pm',
  description: 'Parses classic yarn.lock blocks, detects Yarn Berry vs v1, reads package.json resolutions overrides, and checks Berry constraints via `ta yarn` and `ta analyze`.',
  keywords: ['yarn', 'lockfile', 'berry', 'resolutions', 'constraints'],
  features: [
    { id: 'pm-yarn-adapter:v1-lockfile-parse', name: 'v1 lockfile parse', description: 'Parses classic yarn.lock header blocks into name/range sets with version, resolved URL, integrity flag, and transitive dependencies.', kind: 'adapter' },
    { id: 'pm-yarn-adapter:berry-detect', name: 'Berry detect', description: 'Classifies the flavor as berry vs classic via .yarnrc.yml, a .yarn/ directory, and packageManager major >= 2 evidence.', kind: 'detector' },
    { id: 'pm-yarn-adapter:resolutions', name: 'Resolutions', description: 'Reads the package.json resolutions map and flags each override that bypasses the declared dependency range.', kind: 'policy' },
    { id: 'pm-yarn-adapter:constraints', name: 'Constraints', description: 'Locates the Berry constraints source (.yarn/constraints.pro or yarn.config.cjs) and counts its active rule lines.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(yarnCommand);
    ctx.registerAnalyzer(yarnAnalyzer);
  },
};

export default m;
