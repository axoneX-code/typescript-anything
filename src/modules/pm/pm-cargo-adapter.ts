import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-cargo-adapter — `ta cargo` parses Cargo.toml ([package], [dependencies]
 * with inline tables, [features], [[bench]]), maps feature activation strings,
 * plans cargo bench runs, and records the rust side to .ta/pm-cargo.json.
 */

function unquote(v: string): string {
  const t = v.trim();
  return (t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")) ? t.slice(1, -1) : t;
}

/** Comma split that respects quotes and nested brackets/braces. */
function splitTop(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let quote = '';
  let cur = '';
  for (const ch of s) {
    if (inStr) { cur += ch; if (ch === quote) inStr = false; continue; }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur.trim());
  return parts;
}

function parseInline(v: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const part of splitTop(v.trim().replace(/^\{/, '').replace(/\}$/, ''))) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const raw = part.slice(eq + 1).trim();
    if (raw.startsWith('[')) out[key] = splitTop(raw.slice(1, -1)).filter((x) => x !== '').map(unquote);
    else if (raw === 'true' || raw === 'false') out[key] = raw === 'true';
    else out[key] = unquote(raw);
  }
  return out;
}

interface CargoFacts {
  package: Record<string, unknown>;
  dependencies: Record<string, Record<string, unknown>>;
  devDependencies: Record<string, Record<string, unknown>>;
  features: Record<string, string[]>;
  benches: { name: string | null; harness: boolean }[];
  sections: string[];
}

function parseCargoToml(text: string): CargoFacts {
  const facts: CargoFacts = { package: {}, dependencies: {}, devDependencies: {}, features: {}, benches: [], sections: [] };
  let section = '';
  let depKey = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    const bench = /^\[\[\s*bench\s*\]\]$/.exec(line);
    if (bench) { facts.benches.push({ name: null, harness: true }); section = 'bench'; depKey = ''; continue; }
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header) {
      const name = header[1] ?? '';
      section = name;
      depKey = '';
      facts.sections.push(name);
      const depMatch = /^(dev-)?dependencies\.(.+)$/.exec(name);
      if (depMatch) {
        const key = depMatch[2] ?? '';
        const table = depMatch[1] === 'dev-' ? facts.devDependencies : facts.dependencies;
        table[key] = table[key] ?? {};
        depKey = key;
      }
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (section === 'bench' && facts.benches.length > 0) {
      const last = facts.benches[facts.benches.length - 1] ?? null;
      if (last !== null) {
        if (key === 'name') last.name = unquote(value);
        if (key === 'harness') last.harness = value !== 'false';
      }
      continue;
    }
    if (section === 'dependencies' || section === 'dev-dependencies') {
      const table = section === 'dependencies' ? facts.dependencies : facts.devDependencies;
      table[key] = value.startsWith('{') ? parseInline(value) : { version: unquote(value) };
    } else if (section === 'features') {
      facts.features[key] = value.startsWith('[') ? splitTop(value.slice(1, -1)).filter((x) => x !== '').map(unquote) : [unquote(value)];
    } else if (depKey !== '' && (section.startsWith('dependencies.') || section.startsWith('dev-dependencies.'))) {
      const table = section.startsWith('dev-') ? facts.devDependencies : facts.dependencies;
      const dep = table[depKey] ?? {};
      dep[key] = value.startsWith('[') ? splitTop(value.slice(1, -1)).filter((x) => x !== '').map(unquote)
        : value === 'true' || value === 'false' ? value === 'true' : unquote(value);
    } else if (section === 'package') {
      facts.package[key] = unquote(value);
    }
  }
  return facts;
}

async function collectCargoFacts(root: string): Promise<CargoFacts | null> {
  try { return parseCargoToml(await fsp.readFile(path.join(root, 'Cargo.toml'), 'utf8')); } catch { return null; } // no manifest — callers report it
}

function benchPlans(facts: CargoFacts): string[] {
  const named = facts.benches.filter((b) => b.name !== null);
  if (named.length === 0) return ['cargo bench --benches'];
  return named.map((b) => `cargo bench --bench ${b.name}${b.harness ? '' : '  # harness=false (custom harness)'}`);
}

const cargoCommand: CommandSpec = {
  name: 'cargo',
  summary: 'rust-side recording: Cargo.toml manifest, features, bench plan bridge.',
  usage: 'ta cargo [--json]',
  description: 'Parses Cargo.toml ([package], [dependencies] with inline tables, [features], [[bench]]), maps feature activation strings, plans cargo bench invocations, and records the rust side to .ta/pm-cargo.json.',
  run: async (args, ctx) => {
    const facts = await collectCargoFacts(ctx.config.root);
    if (facts === null) {
      ctx.log.error('no readable Cargo.toml at the project root — nothing to record');
      return 2;
    }
    const record = { tool: 'cargo', ...facts, benchPlans: benchPlans(facts), generatedAt: new Date().toISOString() };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-cargo.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'package', value: `${facts.package.name ?? 'unnamed'} ${facts.package.version ?? ''}`.trim() },
      { metric: 'edition', value: facts.package.edition ?? '2015 (implicit)' },
      { metric: 'dependencies / dev', value: `${Object.keys(facts.dependencies).length} / ${Object.keys(facts.devDependencies).length}` },
      { metric: 'features', value: Object.keys(facts.features).length },
      { metric: 'benches', value: facts.benches.length },
    ]);
    for (const [feat, deps] of Object.entries(facts.features)) ctx.log.info(`feature ${feat}: [${deps.join(', ')}]`);
    for (const plan of benchPlans(facts)) ctx.log.info(`bench bridge: ${plan}`);
    ctx.log.info(`recorded rust-side bridge to ${outPath}`);
    return 0;
  },
};

const cargoAnalyzer: Analyzer = {
  id: 'pm-cargo-adapter',
  name: 'cargo adapter',
  description: 'Findings on the Cargo manifest: edition pins, dependency features, and bench harness configuration.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const facts = await collectCargoFacts(ctx.projectRoot);
    if (facts === null) {
      return [{ analyzer: 'pm-cargo-adapter', file: 'Cargo.toml', message: 'no Cargo.toml — nothing rust-side to audit', severity: 'info' }];
    }
    const findings: Finding[] = [
      { analyzer: 'pm-cargo-adapter', file: 'Cargo.toml', message: `manifest: ${facts.package.name ?? 'unnamed'} ${facts.package.version ?? ''} — ${Object.keys(facts.dependencies).length} deps, ${Object.keys(facts.devDependencies).length} dev-deps, ${Object.keys(facts.features).length} features, sections: ${facts.sections.slice(0, 8).join(', ')}`, severity: 'info' },
    ];
    const edition = typeof facts.package.edition === 'string' ? facts.package.edition : '2015';
    if (edition === '2015') {
      findings.push({ analyzer: 'pm-cargo-adapter', file: 'Cargo.toml', message: 'edition 2015 (or unset) — pin edition = "2021" or newer for current language semantics', severity: 'warn' });
    }
    for (const [feat, deps] of Object.entries(facts.features)) {
      const cross = deps.filter((d) => d.includes('/'));
      if (cross.length > 0) findings.push({ analyzer: 'pm-cargo-adapter', file: 'Cargo.toml', message: `feature "${feat}" reaches into other crates (${cross.join(', ')}) — activation ripples across crate boundaries`, severity: 'info' });
    }
    const harnessBenches = facts.benches.filter((b) => b.harness);
    if (harnessBenches.length > 0) {
      findings.push({ analyzer: 'pm-cargo-adapter', file: 'Cargo.toml', message: `${harnessBenches.length} [[bench]] target(s) keep the default libtest harness — set harness = false to use criterion or custom runners`, severity: 'info' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-cargo-adapter',
  name: 'cargo',
  category: 'pm',
  description: 'Parses Cargo.toml manifests (inline-table dependencies, features, [[bench]] targets), plans cargo bench invocations, and records the rust side via `ta cargo` and `ta analyze`.',
  keywords: ['cargo', 'rust', 'cargo-toml', 'features', 'bench'],
  features: [
    { id: 'pm-cargo-adapter:manifest-parse', name: 'Manifest parse', description: 'Parses [package], [dependencies]/[dev-dependencies] (string and inline-table forms incl. dotted sub-tables), [features], and [[bench]] targets.', kind: 'adapter' },
    { id: 'pm-cargo-adapter:features-map', name: 'Features map', description: 'Maps every [features] entry to its activation strings and flags cross-crate reach-ins like serde/derive.', kind: 'utility' },
    { id: 'pm-cargo-adapter:bench-bridge', name: 'Bench bridge', description: 'Turns [[bench]] targets into cargo bench plans and flags benches still on the default libtest harness.', kind: 'adapter' },
    { id: 'pm-cargo-adapter:record-bridge', name: 'Record bridge', description: 'Writes the .ta/pm-cargo.json artifact (manifest, features, bench plans) so the pipeline can consume the rust side.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(cargoCommand);
    ctx.registerAnalyzer(cargoAnalyzer);
  },
};

export default m;
