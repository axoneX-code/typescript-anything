import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-deno-adapter — `ta deno` maps deno.json (JSONC): the import map with
 * npm:/jsr: scheme classification, the tasks table, the permissions object
 * as allow/deny flag sets, and npm specifier pins cross-checked against
 * package.json.
 */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** JSONC to JSON: drop line and block comments plus trailing commas, then parse. */
function parseJsonc(text: string): Record<string, unknown> | null {
  let out = '';
  let inStr = false;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i] ?? '';
    if (inStr) {
      out += c;
      if (c === '\\' && i + 1 < text.length) { out += text[i + 1] ?? ''; i++; continue; }
      if (c === quote) inStr = false;
      continue;
    }
    if (c === '"' || c === "'") { inStr = true; quote = c; out += c; continue; }
    if (c === '/' && text[i + 1] === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && text[i + 1] === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  try {
    const v: unknown = JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
    return isPlainRecord(v) ? v : null;
  } catch {
    return null;
  }
}

function schemeOf(specifier: string): string {
  const m = /^([a-z]+):/i.exec(specifier);
  if (m) return m[1] ?? 'unknown';
  return specifier.startsWith('./') || specifier.startsWith('../') ? 'relative' : 'bare';
}

function permissionFlags(perms: Record<string, unknown>): { flags: string[]; risky: string[] } {
  const flags: string[] = [];
  const risky: string[] = [];
  for (const [key, value] of Object.entries(perms)) {
    const m = /^(allow|deny)-([a-z-]+)$/.exec(key);
    if (m === null || (m[1] !== 'allow' && m[1] !== 'deny')) continue;
    const flag = `--${m[1]}-${m[2]}`;
    if (value === true || value === 'all') {
      flags.push(flag);
      if (m[1] === 'allow' && (m[2] === 'all' || value === true)) risky.push(`${flag} grants the whole permission scope`);
      if (m[2] === 'hrtime' && m[1] === 'allow') risky.push('--allow-hrtime enables high-resolution timing side channels');
    } else if (Array.isArray(value)) {
      const list = value.filter((v): v is string => typeof v === 'string');
      if (list.length > 0) flags.push(`${flag}=${list.join(',')}`);
    }
  }
  return { flags, risky };
}

interface DenoFacts {
  denoJson: Record<string, unknown> | null;
  imports: Record<string, string>;
  schemes: Record<string, number>;
  npmPins: { name: string; range: string }[];
  tasks: Record<string, string>;
  permissions: { flags: string[]; risky: string[] };
  packageJsonDeps: string[];
}

async function collectDenoFacts(root: string): Promise<DenoFacts> {
  let denoJson: Record<string, unknown> | null = null;
  for (const name of ['deno.json', 'deno.jsonc']) {
    try {
      denoJson = parseJsonc(await fsp.readFile(path.join(root, name), 'utf8'));
      if (denoJson !== null) break;
    } catch { /* try the next candidate name */ }
  }
  const imports: Record<string, string> = {};
  const schemes: Record<string, number> = {};
  const npmPins: { name: string; range: string }[] = [];
  if (denoJson !== null && isPlainRecord(denoJson.imports)) {
    for (const [alias, raw] of Object.entries(denoJson.imports)) {
      if (typeof raw !== 'string') continue;
      imports[alias] = raw;
      const scheme = schemeOf(raw);
      schemes[scheme] = (schemes[scheme] ?? 0) + 1;
      const pin = /^(?:npm|jsr):(.+)@([^@]+)$/.exec(raw);
      if (pin) npmPins.push({ name: pin[1] ?? '', range: pin[2] ?? '' });
    }
  }
  const tasks: Record<string, string> = {};
  if (denoJson !== null && isPlainRecord(denoJson.tasks)) {
    for (const [name, raw] of Object.entries(denoJson.tasks)) {
      if (typeof raw === 'string') tasks[name] = raw;
      else if (isPlainRecord(raw) && typeof raw.command === 'string') tasks[name] = raw.command;
    }
  }
  let packageJsonDeps: string[] = [];
  try {
    const pkg: unknown = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8'));
    if (isPlainRecord(pkg) && isPlainRecord(pkg.dependencies)) packageJsonDeps = Object.keys(pkg.dependencies);
  } catch { /* no package.json — npm: pins stand alone */ }
  const perms = denoJson !== null && isPlainRecord(denoJson.permissions) ? permissionFlags(denoJson.permissions) : { flags: [], risky: [] };
  return { denoJson, imports, schemes, npmPins, tasks, permissions: perms, packageJsonDeps };
}

const denoCommand: CommandSpec = {
  name: 'deno',
  summary: 'deno-side summary: imports map, tasks, permissions, npm specifier pins.',
  usage: 'ta deno [--json]',
  description: 'Parses deno.json/deno.jsonc (JSONC-tolerant), classifies import map entries by scheme (npm/jsr/http/file), maps the tasks table, converts the permissions object into --allow-*/--deny-* flags, and cross-checks npm: pins against package.json; records .ta/pm-deno.json.',
  run: async (args, ctx) => {
    const facts = await collectDenoFacts(ctx.config.root);
    const record = {
      tool: 'deno', denoJsonFound: facts.denoJson !== null, imports: facts.imports,
      schemes: facts.schemes, npmPins: facts.npmPins, tasks: facts.tasks,
      permissions: facts.permissions, packageJsonDeps: facts.packageJsonDeps,
      generatedAt: new Date().toISOString(),
    };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-deno.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'deno.json', value: facts.denoJson !== null ? 'found' : 'absent' },
      { metric: 'import aliases', value: Object.keys(facts.imports).length },
      { metric: 'tasks', value: Object.keys(facts.tasks).length },
      { metric: 'npm/jsr pins', value: facts.npmPins.length },
      { metric: 'permission flags', value: facts.permissions.flags.join(' ') || 'none declared' },
    ]);
    for (const [alias, spec] of Object.entries(facts.imports)) ctx.log.info(`import ${alias} -> ${spec} (${schemeOf(spec)})`);
    for (const [name, cmd] of Object.entries(facts.tasks)) ctx.log.info(`deno task ${name}: ${cmd}`);
    for (const pin of facts.npmPins) ctx.log.info(`npm/jsr pin: ${pin.name}@${pin.range}`);
    ctx.log.info(`recorded deno summary to ${outPath}`);
    return 0;
  },
};

const denoAnalyzer: Analyzer = {
  id: 'pm-deno-adapter',
  name: 'deno adapter',
  description: 'Findings on deno.json import maps, task definitions, permission scopes, and npm specifier mirroring.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const facts = await collectDenoFacts(ctx.projectRoot);
    if (facts.denoJson === null) {
      findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: 'no deno.json/deno.jsonc — nothing Deno-specific to audit', severity: 'info' });
      return findings;
    }
    findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: `import map: ${Object.keys(facts.imports).length} alias(es) by scheme ${Object.entries(facts.schemes).map(([s, n]) => `${s}:${n}`).join(' ')}`, severity: 'info' });
    findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: `tasks: ${Object.keys(facts.tasks).length} declared${Object.keys(facts.tasks).length > 0 ? ` (${Object.keys(facts.tasks).slice(0, 8).join(', ')})` : ''}`, severity: 'info' });
    for (const risk of facts.permissions.risky) {
      findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: `permissions: ${risk}`, severity: 'warn' });
    }
    if (facts.permissions.flags.length === 0) {
      findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: 'no permissions object — Deno defaults to the sandbox (all permissions denied unless prompted)', severity: 'info' });
    }
    const unmirrored = facts.npmPins.filter((p) => !facts.packageJsonDeps.includes(p.name));
    if (facts.npmPins.length > 0 && unmirrored.length > 0) {
      findings.push({ analyzer: 'pm-deno-adapter', file: 'deno.json', message: `${unmirrored.length} npm: specifier pin(s) not mirrored in package.json dependencies: ${unmirrored.map((p) => p.name).join(', ')} — node tooling cannot see them`, severity: 'warn' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-deno-adapter',
  name: 'deno',
  category: 'pm',
  description: 'Maps deno.json: import map with npm:/jsr: scheme classification, the tasks table, permissions as --allow/--deny flags, and npm specifier pins via `ta deno` and `ta analyze`.',
  keywords: ['deno', 'deno-json', 'imports', 'tasks', 'permissions', 'npm-specifiers'],
  features: [
    { id: 'pm-deno-adapter:imports-map', name: 'Imports map', description: 'Parses the deno.json imports map and classifies every alias by scheme: npm:, jsr:, http(s):, file:, relative, or bare.', kind: 'adapter' },
    { id: 'pm-deno-adapter:tasks-map', name: 'Tasks map', description: 'Flattens the deno.json tasks table (string or {command, description} form) into runnable `deno task` command strings.', kind: 'utility' },
    { id: 'pm-deno-adapter:permissions', name: 'Permissions', description: 'Converts the permissions object into --allow-*/--deny-* flags and flags whole-scope allows and --allow-hrtime as risky.', kind: 'policy' },
    { id: 'pm-deno-adapter:npm-specifiers', name: 'Npm specifiers', description: 'Extracts npm:/jsr: version pins from the import map and cross-checks them against package.json dependencies.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerCommand(denoCommand);
    ctx.registerAnalyzer(denoAnalyzer);
  },
};

export default m;
