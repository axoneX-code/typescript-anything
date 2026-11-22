import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-go-adapter — `ta golang` parses go.mod (module path, go directive,
 * require/replace/exclude blocks) and go.sum pin counts, discovers *_test.go
 * packages for the `go test` bridge, and maps Benchmark funcs into
 * `go test -bench` plans; records .ta/pm-go.json.
 */

interface GoMod {
  module: string | null;
  goDirective: string | null;
  requires: { path: string; version: string; indirect: boolean }[];
  replaces: { from: string; to: string }[];
  excludes: { path: string; version: string }[];
}

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

function parseGoMod(text: string): GoMod {
  const mod: GoMod = { module: null, goDirective: null, requires: [], replaces: [], excludes: [] };
  let block: 'require' | 'replace' | 'exclude' | 'retract' | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('//')) continue;
    if (line === 'require (' || line === 'replace (' || line === 'exclude (') {
      block = line === 'require (' ? 'require' : line === 'replace (' ? 'replace' : 'exclude';
      continue;
    }
    if (line === ')') { block = null; continue; }
    const stripComment = line.split('//')[0]?.trim() ?? '';
    const indirect = /\/\/\s*indirect/.test(line);
    if (block === 'require') {
      const parts = stripComment.split(/\s+/);
      if (parts.length >= 2) mod.requires.push({ path: parts[0] ?? '', version: parts[1] ?? '', indirect });
      continue;
    }
    if (block === 'replace') {
      const m = /^(\S+)\s+(?:=>\s+)?(.+)$/.exec(stripComment);
      if (m) mod.replaces.push({ from: m[1] ?? '', to: (m[2] ?? '').trim() });
      continue;
    }
    if (block === 'exclude') {
      const parts = stripComment.split(/\s+/);
      if (parts.length >= 2) mod.excludes.push({ path: parts[0] ?? '', version: parts[1] ?? '' });
      continue;
    }
    const moduleLine = /^module\s+(\S+)/.exec(stripComment);
    if (moduleLine) { mod.module = moduleLine[1] ?? null; continue; }
    const goLine = /^go\s+(\S+)/.exec(stripComment);
    if (goLine) { mod.goDirective = goLine[1] ?? null; continue; }
    const singleRequire = /^require\s+(\S+)\s+(\S+)/.exec(stripComment);
    if (singleRequire) mod.requires.push({ path: singleRequire[1] ?? '', version: singleRequire[2] ?? '', indirect });
    const singleReplace = /^replace\s+(\S+)\s*=>\s*(.+)$/.exec(stripComment);
    if (singleReplace) mod.replaces.push({ from: singleReplace[1] ?? '', to: (singleReplace[2] ?? '').trim() });
  }
  return mod;
}

/** Bounded async walk for *_test.go files (skips vendor/.git/testdata). */
async function findTestFiles(root: string, dir = '', depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 5 || out.length > 300) return out;
  let entries;
  try { entries = await fsp.readdir(path.join(root, dir), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'vendor' || e.name === 'testdata') continue;
    if (e.isDirectory()) await findTestFiles(root, path.join(dir, e.name), depth + 1, out);
    else if (e.isFile() && e.name.endsWith('_test.go')) out.push(path.posix.join(dir, e.name));
  }
  return out;
}

async function collectGoFacts(root: string): Promise<{ mod: GoMod | null; goSumModules: number; testPkgs: { dir: string; files: number; tests: number; benchmarks: string[] }[] }> {
  const modText = await readText(path.join(root, 'go.mod'));
  const mod = modText === null ? null : parseGoMod(modText);
  const sumText = await readText(path.join(root, 'go.sum'));
  const pinned = new Set<string>();
  for (const line of (sumText ?? '').split('\n')) {
    const parts = line.trim().split(/\s+/);
    if (parts.length >= 2) pinned.add(`${parts[0]} ${parts[1]?.replace(/\/go\.mod$/, '')}`);
  }
  const testFiles = await findTestFiles(root);
  const byDir = new Map<string, string[]>();
  for (const f of testFiles) {
    const dir = path.posix.dirname(f);
    byDir.set(dir, [...(byDir.get(dir) ?? []), f]);
  }
  const testPkgs: { dir: string; files: number; tests: number; benchmarks: string[] }[] = [];
  for (const [dir, files] of byDir) {
    let tests = 0;
    const benchmarks: string[] = [];
    for (const f of files) {
      const text = await readText(path.join(root, f));
      if (text === null) continue;
      tests += (text.match(/^func\s+Test[A-Za-z0-9_]*\s*\(/gm) ?? []).length;
      for (const m of text.matchAll(/^func\s+(Benchmark[A-Za-z0-9_]*)\s*\(/gm)) benchmarks.push(m[1] ?? '');
    }
    testPkgs.push({ dir: dir === '.' ? './...' : `./${dir}`, files: files.length, tests, benchmarks });
  }
  return { mod, goSumModules: pinned.size, testPkgs };
}

const goCommand: CommandSpec = {
  name: 'golang',
  summary: 'go-side recording: go.mod parse, test bridge, bench plans, pins.',
  usage: 'ta golang [--json]',
  description: 'Parses go.mod (module, go directive, require/replace/exclude) and go.sum pins, discovers *_test.go packages with Test/Benchmark funcs, and records the go side to .ta/pm-go.json. (Named golang because `ta go` is the full-pipeline builtin.)',
  run: async (args, ctx) => {
    const facts = await collectGoFacts(ctx.config.root);
    if (facts.mod === null) {
      ctx.log.error('no readable go.mod at the project root — nothing to record');
      return 2;
    }
    const record = { tool: 'go', ...facts.mod, goSumModules: facts.goSumModules, testPkgs: facts.testPkgs, generatedAt: new Date().toISOString() };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-go.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'module', value: facts.mod.module ?? 'unset' },
      { metric: 'go directive', value: facts.mod.goDirective ?? 'unset' },
      { metric: 'requires (indirect)', value: `${facts.mod.requires.length} (${facts.mod.requires.filter((r) => r.indirect).length})` },
      { metric: 'replaces / excludes', value: `${facts.mod.replaces.length} / ${facts.mod.excludes.length}` },
      { metric: 'go.sum pins', value: facts.goSumModules },
      { metric: 'test packages', value: facts.testPkgs.length },
    ]);
    for (const pkg of facts.testPkgs) ctx.log.info(`test bridge: go test ${pkg.dir} — ${pkg.tests} Test func(s) in ${pkg.files} file(s)`);
    for (const pkg of facts.testPkgs) for (const bench of pkg.benchmarks) ctx.log.info(`bench bridge: go test -bench=${bench.replace(/^Benchmark/, '')} ${pkg.dir}`);
    ctx.log.info(`recorded go-side bridge to ${outPath}`);
    return 0;
  },
};

const goAnalyzer: Analyzer = {
  id: 'pm-go-adapter',
  name: 'go adapter',
  description: 'Findings on go.mod shape, go.sum pinning, and test-package coverage.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const facts = await collectGoFacts(ctx.projectRoot);
    if (facts.mod === null) {
      return [{ analyzer: 'pm-go-adapter', file: 'go.mod', message: 'no go.mod — nothing go-side to audit', severity: 'info' }];
    }
    const findings: Finding[] = [
      { analyzer: 'pm-go-adapter', file: 'go.mod', message: `module ${facts.mod.module ?? 'unset'}${facts.mod.goDirective ? ` (go ${facts.mod.goDirective})` : ''}: ${facts.mod.requires.length} requires, ${facts.mod.replaces.length} replaces, ${facts.mod.excludes.length} excludes, ${facts.goSumModules} go.sum pins`, severity: 'info' },
    ];
    if (facts.mod.goDirective === null) {
      findings.push({ analyzer: 'pm-go-adapter', file: 'go.mod', message: 'no `go` directive — toolchain semantics fall back to a legacy default; pin one explicitly', severity: 'warn' });
    }
    const localReplaces = facts.mod.replaces.filter((r) => r.to.startsWith('.') || r.to.includes('/./') || !r.to.includes('@'));
    for (const r of localReplaces.slice(0, 5)) {
      findings.push({ analyzer: 'pm-go-adapter', file: 'go.mod', message: `replace ${r.from} -> ${r.to} points at a local path — builds are machine-dependent until it is published`, severity: 'warn' });
    }
    if (facts.goSumModules > 0 && facts.mod.requires.length === 0) {
      findings.push({ analyzer: 'pm-go-adapter', file: 'go.sum', message: 'go.sum pins exist but go.mod declares no direct requires — pins are orphaned or stale', severity: 'warn' });
    }
    if (facts.testPkgs.length === 0) {
      findings.push({ analyzer: 'pm-go-adapter', file: 'go.mod', message: 'no *_test.go files found (depth-capped walk) — `go test ./...` has nothing to run', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-go-adapter', file: facts.testPkgs[0]?.dir ?? '.', message: `${facts.testPkgs.length} test package(s), ${facts.testPkgs.reduce((a, p) => a + p.tests, 0)} Test funcs, ${facts.testPkgs.reduce((a, p) => a + p.benchmarks.length, 0)} Benchmark funcs`, severity: 'info' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-go-adapter',
  name: 'go',
  category: 'pm',
  description: 'Parses go.mod/go.sum, discovers *_test.go packages for the go test bridge, and maps Benchmark funcs to bench plans via `ta golang` and `ta analyze`.',
  keywords: ['go', 'golang', 'go-mod', 'go-sum', 'test', 'bench'],
  features: [
    { id: 'pm-go-adapter:module-detect', name: 'Module detect', description: 'Parses go.mod for the module path and go directive with require (block and single-line), replace, and exclude directives.', kind: 'detector' },
    { id: 'pm-go-adapter:test-bridge', name: 'Test bridge', description: 'Bounded walk finds *_test.go packages (vendor/testdata skipped), counts Test funcs per package, and emits `go test ./pkg` plans.', kind: 'adapter' },
    { id: 'pm-go-adapter:bench-bridge', name: 'Bench bridge', description: 'Extracts Benchmark funcs from test files and maps each to a `go test -bench=<name> ./pkg` invocation.', kind: 'adapter' },
    { id: 'pm-go-adapter:version-pins', name: 'Version pins', description: 'Counts go.sum pinned modules and cross-checks them against go.mod requires to flag orphaned or stale pins.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(goCommand);
    ctx.registerAnalyzer(goAnalyzer);
  },
};

export default m;
