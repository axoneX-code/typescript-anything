import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-bun-adapter — `ta bun` detects the Bun lockfile family (binary
 * bun.lockb vs the text bun.lock JSONC), parses bunfig.toml sections,
 * bridges package.json test scripts to `bun test`, and rewrites npx
 * script commands into bunx equivalents.
 */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

/** Binary lockfiles decode to U+FFFD replacement chars — a UTF-8 sniff detects them. */
async function sniffLockfile(file: string): Promise<'binary' | 'text' | null> {
  try {
    const buf = await fsp.readFile(file);
    if (buf.length === 0) return 'binary'; // empty lockfile — treat as present binary
    const head = buf.subarray(0, Math.min(buf.length, 512));
    return head.includes(0) || head.toString('utf8').includes('\uFFFD') ? 'binary' : 'text';
  } catch {
    return null;
  }
}

async function statSafe(file: string): Promise<number | null> {
  try { return (await fsp.stat(file)).size; } catch { return null; }
}

function parseBunfig(text: string | null): { sections: string[]; keys: Record<string, string> } {
  const sections: string[] = [];
  const keys: Record<string, string> = {};
  if (text === null) return { sections, keys };
  let section = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const sm = /^\[([^\]]+)\]$/.exec(line);
    if (sm) { section = sm[1] ?? ''; sections.push(section); continue; }
    const eq = line.indexOf('=');
    if (eq > 0) keys[`${section}.${line.slice(0, eq).trim()}`] = line.slice(eq + 1).trim();
  }
  return { sections, keys };
}

interface BunFacts {
  lockfile: { name: string; kind: 'binary' | 'text' | null; bytes: number | null };
  bunfig: { sections: string[]; keys: Record<string, string> };
  scripts: Record<string, string>;
  testBridge: { script: string; command: string; plan: string; foreignRunner: boolean } | null;
  bunxRewrites: { script: string; from: string; to: string }[];
}

async function collectBunFacts(root: string): Promise<BunFacts> {
  let scripts: Record<string, string> = {};
  try {
    const pkg: unknown = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8'));
    if (isPlainRecord(pkg) && isPlainRecord(pkg.scripts)) {
      for (const [k, v] of Object.entries(pkg.scripts)) if (typeof v === 'string') scripts[k] = v;
    }
  } catch { /* no package.json — bunfig/lockfile still stand alone */ }
  const lockb = await sniffLockfile(path.join(root, 'bun.lockb'));
  const lock = await sniffLockfile(path.join(root, 'bun.lock'));
  const kind = lockb !== null ? lockb : lock;
  const name = lockb !== null ? 'bun.lockb' : lock !== null ? 'bun.lock' : 'none';
  const testScript = scripts.test;
  const usesForeignRunner = testScript !== undefined && /\b(jest|vitest|mocha|node\s+--test)\b/.test(testScript);
  const testBridge = testScript === undefined
    ? null
    : { script: 'test', command: testScript, plan: 'bun test', foreignRunner: usesForeignRunner };
  const bunxRewrites: { script: string; from: string; to: string }[] = [];
  for (const [name2, cmd] of Object.entries(scripts)) {
    if (/\bnpx\s+/.test(cmd)) bunxRewrites.push({ script: name2, from: cmd, to: cmd.replace(/\bnpx\s+/g, 'bunx ') });
  }
  return {
    lockfile: { name, kind, bytes: await statSafe(path.join(root, name === 'none' ? 'bun.lockb' : name)) },
    bunfig: parseBunfig(await readText(path.join(root, 'bunfig.toml'))),
    scripts, testBridge, bunxRewrites,
  };
}

const bunCommand: CommandSpec = {
  name: 'bun',
  summary: 'bun-side summary: lockfile detect, bunfig parse, test bridge, bunx rewrites.',
  usage: 'ta bun [--json]',
  description: 'Detects bun.lockb vs bun.lock (UTF-8 sniff), parses bunfig.toml sections and keys, maps the package.json test script to `bun test`, and rewrites npx usage to bunx; records .ta/pm-bun.json.',
  run: async (args, ctx) => {
    const facts = await collectBunFacts(ctx.config.root);
    const record = {
      tool: 'bun', lockfile: facts.lockfile, bunfig: facts.bunfig,
      scriptCount: Object.keys(facts.scripts).length, testBridge: facts.testBridge,
      bunxRewrites: facts.bunxRewrites, generatedAt: new Date().toISOString(),
    };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-bun.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'lockfile', value: facts.lockfile.name },
      { metric: 'lockfile kind', value: facts.lockfile.kind ?? 'absent' },
      { metric: 'lockfile bytes', value: facts.lockfile.bytes ?? 0 },
      { metric: 'bunfig sections', value: facts.bunfig.sections.join(',') || 'none' },
      { metric: 'bunfig keys', value: Object.keys(facts.bunfig.keys).length },
      { metric: 'scripts', value: Object.keys(facts.scripts).length },
    ]);
    if (facts.testBridge !== null) ctx.log.info(`test bridge: "${facts.testBridge.script}" -> ${facts.testBridge.plan}${facts.testBridge.command !== facts.testBridge.plan ? ` (was: ${facts.testBridge.command})` : ''}${facts.testBridge.foreignRunner ? ' — replaces the external runner' : ''}`);
    for (const rw of facts.bunxRewrites) ctx.log.info(`bunx bridge [${rw.script}]: ${rw.from} -> ${rw.to}`);
    for (const [k, v] of Object.entries(facts.bunfig.keys)) ctx.log.info(`bunfig ${k} = ${v}`);
    ctx.log.info(`recorded bun summary to ${outPath}`);
    return 0;
  },
};

const bunAnalyzer: Analyzer = {
  id: 'pm-bun-adapter',
  name: 'bun adapter',
  description: 'Findings on the Bun lockfile family, bunfig.toml configuration, test-script bridging, and npx→bunx opportunities.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const facts = await collectBunFacts(ctx.projectRoot);
    if (facts.lockfile.kind === null) {
      findings.push({ analyzer: 'pm-bun-adapter', file: 'bun.lockb', message: 'no bun.lockb/bun.lock — `bun install` writes the lockfile that makes bun installs reproducible', severity: 'info' });
    } else {
      findings.push({ analyzer: 'pm-bun-adapter', file: facts.lockfile.name, message: `${facts.lockfile.name} detected (${facts.lockfile.kind}, ${facts.lockfile.bytes ?? 0} bytes)${facts.lockfile.name === 'bun.lockb' ? ' — Bun 1.1+ also writes the text bun.lock; prefer it for diffs' : ''}`, severity: 'info' });
    }
    if (facts.bunfig.sections.length > 0) {
      findings.push({ analyzer: 'pm-bun-adapter', file: 'bunfig.toml', message: `bunfig.toml sections: ${facts.bunfig.sections.join(', ')} (${Object.keys(facts.bunfig.keys).length} keys)`, severity: 'info' });
    }
    if (facts.testBridge !== null) {
      findings.push({ analyzer: 'pm-bun-adapter', file: 'package.json', message: `test bridge: "test" runs \`${facts.testBridge.command}\` — under Bun use \`bun test\``, severity: 'info' });
    }
    for (const rw of facts.bunxRewrites) {
      findings.push({ analyzer: 'pm-bun-adapter', file: 'package.json', message: `script "${rw.script}" uses npx — Bun's equivalent is \`${rw.to}\``, severity: 'warn' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-bun-adapter',
  name: 'bun',
  category: 'pm',
  description: 'Detects Bun lockfiles (binary bun.lockb or text bun.lock), parses bunfig.toml, bridges test scripts to `bun test`, and rewrites npx script commands to bunx via `ta bun` and `ta analyze`.',
  keywords: ['bun', 'bunfig', 'lockfile', 'bunx', 'test'],
  features: [
    { id: 'pm-bun-adapter:lockfile-detect', name: 'Lockfile detect', description: 'Sniffs bun.lockb (binary, U+FFFD/NUL bytes) vs bun.lock (text JSONC) and reports the lockfile family with its byte size.', kind: 'detector' },
    { id: 'pm-bun-adapter:bunfig-parse', name: 'Bunfig parse', description: 'Parses bunfig.toml into section names and dotted `section.key = value` settings without a TOML dependency.', kind: 'adapter' },
    { id: 'pm-bun-adapter:test-bridge', name: 'Test bridge', description: 'Maps the package.json test script (jest/vitest/mocha/node --test included) to the native `bun test` invocation.', kind: 'adapter' },
    { id: 'pm-bun-adapter:bunx-bridge', name: 'Bunx bridge', description: 'Rewrites every script command that shells out through npx into its bun-native `bunx` equivalent.', kind: 'transform' },
  ],
  register(ctx) {
    ctx.registerCommand(bunCommand);
    ctx.registerAnalyzer(bunAnalyzer);
  },
};

export default m;
