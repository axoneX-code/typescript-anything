import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/**
 * pm-uv-adapter — `ta uv` records the python side: pyproject.toml ([project]
 * + [tool.uv]) parse, .venv/pyvenv.cfg detection, requires-python pin checks
 * against the venv interpreter, and the uv.lock bridge to .ta/pm-uv.json.
 */

function scalar(raw: string): unknown {
  const v = raw.trim();
  if (v === 'true' || v === 'false') return v === 'true';
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  const str = /^"([^"]*)"$/.exec(v) ?? /^'([^']*)'$/.exec(v);
  return str ? str[1] ?? '' : v; // inline tables/dates stay raw
}

function splitTopLevel(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inStr = false;
  let quote = '';
  let cur = '';
  for (const ch of s) {
    if (inStr) { cur += ch; if (ch === quote) inStr = false; continue; }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; cur += ch; continue; }
    if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur.trim());
  return parts;
}

function parseArray(body: string): string[] {
  return splitTopLevel(body.slice(body.indexOf('[') + 1, body.lastIndexOf(']'))).filter((v) => v !== '').map((v) => String(scalar(v)));
}

/** TOML-lite: sections, array-of-tables, scalars, single and multi-line arrays. */
function parseToml(text: string): { tables: Record<string, Record<string, unknown>>; arrayTables: Record<string, Record<string, unknown>[]> } {
  const tables: Record<string, Record<string, unknown>> = { '': {} }; // '' holds root-level keys
  const arrayTables: Record<string, Record<string, unknown>[]> = {};
  let current: Record<string, unknown> = tables[''] ?? {};
  let pendingKey: string | null = null;
  let pending = '';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (pendingKey !== null) {
      pending += raw.trimEnd();
      const closed = (pending.match(/\]/g) ?? []).length >= (pending.match(/\[/g) ?? []).length;
      if (closed) { current[pendingKey] = parseArray(pending); pendingKey = null; pending = ''; }
      else pending += '\n';
      continue;
    }
    if (line === '' || line.startsWith('#')) continue;
    const arrHeader = /^\[\[\s*([^\]]+?)\s*\]\]$/.exec(line);
    if (arrHeader) {
      const name = arrHeader[1] ?? '';
      (arrayTables[name] ??= []).push({});
      current = (arrayTables[name] ?? []).at(-1) ?? {};
      continue;
    }
    const header = /^\[\s*([^\]]+?)\s*\]$/.exec(line);
    if (header) {
      const name = header[1] ?? '';
      current = tables[name] = tables[name] ?? {};
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (value.startsWith('[') && (value.match(/\]/g) ?? []).length < (value.match(/\[/g) ?? []).length) {
      pendingKey = key;
      pending = value + '\n';
      continue;
    }
    current[key] = value.startsWith('[') ? parseArray(value) : scalar(value);
  }
  return { tables, arrayTables };
}

async function readText(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

function pyMinor(version: string): number {
  const m = /^(\d+)\.(\d+)/.exec(version.trim());
  return m ? Number(m[1]) * 100 + Number(m[2]) : -1;
}

interface UvFacts {
  projectName: string | null; projectVersion: string | null; requiresPython: string | null;
  dependencies: string[]; toolUv: Record<string, unknown>;
  venv: { version: string | null; home: string | null } | null;
  uvLock: { version: string | null; packages: string[] } | null; pinVerdict: string;
}

async function collectUvFacts(root: string): Promise<UvFacts> {
  const pyproject = await readText(path.join(root, 'pyproject.toml'));
  const parsed = pyproject === null ? { tables: {}, arrayTables: {} } : parseToml(pyproject);
  const project = parsed.tables.project ?? {};
  const deps = Array.isArray(project.dependencies) ? (project.dependencies as unknown[]).map(String) : [];
  const pyvenv = await readText(path.join(root, '.venv', 'pyvenv.cfg'));
  const cfg: Record<string, string> = {};
  for (const line of (pyvenv ?? '').split('\n')) {
    const eq = line.indexOf('=');
    if (eq > 0) cfg[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  const venv = pyvenv === null ? null : { version: cfg.version ?? null, home: cfg.home ?? null };
  const lockText = await readText(path.join(root, 'uv.lock'));
  const lockParsed = lockText === null ? null : parseToml(lockText);
  const uvLock = lockParsed === null ? null : {
    version: lockParsed.tables['']?.version === undefined ? null : String(lockParsed.tables['']?.version),
    packages: (lockParsed.arrayTables.package ?? []).map((p) => String(p.name ?? '')).filter((n) => n !== ''),
  };
  const requiresPython = typeof project['requires-python'] === 'string' ? project['requires-python'] : null;
  const floor = requiresPython === null ? null : /^>=\s*(\d+\.\d+)/.exec(requiresPython);
  const pinVerdict = floor === null || venv === null || venv.version === null ? 'no requires-python pin to check'
    : pyMinor(venv.version) < pyMinor(floor[1] ?? '')
      ? `venv ${venv.version} violates ${requiresPython} — recreate with uv venv`
      : `venv ${venv.version} satisfies ${requiresPython}`;
  return {
    projectName: typeof project.name === 'string' ? project.name : null,
    projectVersion: typeof project.version === 'string' ? project.version : null,
    requiresPython, dependencies: deps, toolUv: parsed.tables['tool.uv'] ?? {}, venv, uvLock, pinVerdict,
  };
}

const uvCommand: CommandSpec = {
  name: 'uv',
  summary: 'python-side recording: pyproject parse, venv detect, pins, uv.lock bridge.',
  usage: 'ta uv [--json]',
  description: 'Parses pyproject.toml ([project], [tool.uv]) with a TOML-lite parser, detects .venv via pyvenv.cfg, checks requires-python against the venv interpreter, reads the uv.lock package table, and records .ta/pm-uv.json.',
  run: async (args, ctx) => {
    const facts = await collectUvFacts(ctx.config.root);
    const record = { tool: 'uv', ...facts, generatedAt: new Date().toISOString() };
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    const outPath = path.join(ctx.config.artifactsDir, 'pm-uv.json');
    await fsp.writeFile(outPath, JSON.stringify(record, null, 2) + '\n', 'utf8');
    if (args.flags.json === true) { process.stdout.write(JSON.stringify(record, null, 2) + '\n'); return 0; }
    ctx.log.table([
      { metric: 'project', value: `${facts.projectName ?? 'unnamed'} ${facts.projectVersion ?? ''}`.trim() },
      { metric: 'requires-python / venv', value: `${facts.requiresPython ?? 'unset'} / ${facts.venv?.version ?? 'absent'}` },
      { metric: 'uv.lock', value: facts.uvLock === null ? 'absent' : `v${facts.uvLock.version ?? '?'} / ${facts.uvLock.packages.length} pkgs` },
      { metric: 'dependencies', value: facts.dependencies.length },
    ]);
    ctx.log.info(`pin verdict: ${facts.pinVerdict}`);
    for (const dep of facts.dependencies.slice(0, 8)) ctx.log.info(`requires: ${dep}`);
    ctx.log.info(`recorded python-side bridge to ${outPath}`);
    return 0;
  },
};

const uvAnalyzer: Analyzer = {
  id: 'pm-uv-adapter',
  name: 'uv adapter',
  description: 'Findings on the python side: pyproject pins, .venv presence and interpreter match, and uv.lock coverage.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const facts = await collectUvFacts(ctx.projectRoot);
    if (facts.projectName === null && facts.requiresPython === null && facts.dependencies.length === 0) {
      return [{ analyzer: 'pm-uv-adapter', file: 'pyproject.toml', message: 'no parsable pyproject.toml — nothing python-side to audit', severity: 'info' }];
    }
    const findings: Finding[] = [{ analyzer: 'pm-uv-adapter', file: 'pyproject.toml', message: `project ${facts.projectName ?? 'unnamed'}${facts.projectVersion ? ` ${facts.projectVersion}` : ''}: ${facts.dependencies.length} dependencies${facts.requiresPython ? `, requires-python ${facts.requiresPython}` : ''}`, severity: 'info' }];
    if (facts.venv === null) {
      findings.push({ analyzer: 'pm-uv-adapter', file: '.venv/pyvenv.cfg', message: 'no .venv detected — `uv venv && uv sync` creates the pinned environment', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-uv-adapter', file: '.venv/pyvenv.cfg', message: `venv: python ${facts.venv.version ?? 'unknown'} (home: ${facts.venv.home ?? 'unknown'}) — ${facts.pinVerdict}`, severity: facts.pinVerdict.includes('violates') ? 'error' : 'info' });
    }
    if (facts.uvLock === null) {
      findings.push({ analyzer: 'pm-uv-adapter', file: 'uv.lock', message: 'no uv.lock — `uv lock` pins the resolved environment for reproducible syncs', severity: 'warn' });
    } else {
      findings.push({ analyzer: 'pm-uv-adapter', file: 'uv.lock', message: `uv.lock present: ${facts.uvLock.packages.length} pinned packages`, severity: 'info' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'pm-uv-adapter',
  name: 'uv',
  category: 'pm',
  description: 'Records the python side via uv: pyproject.toml parsing, .venv detection, requires-python pin checks against the venv interpreter, and the uv.lock package bridge via `ta uv` and `ta analyze`.',
  keywords: ['uv', 'python', 'pyproject', 'venv', 'uv-lock'],
  features: [
    { id: 'pm-uv-adapter:pyproject-parse', name: 'Pyproject parse', description: 'TOML-lite parse of pyproject.toml: [project] name/version/requires-python/dependencies plus [tool.uv] settings.', kind: 'adapter' },
    { id: 'pm-uv-adapter:venv-detect', name: 'Venv detect', description: 'Reads .venv/pyvenv.cfg for the interpreter version and home, reporting absence when no venv exists.', kind: 'detector' },
    { id: 'pm-uv-adapter:version-pins', name: 'Version pins', description: 'Compares requires-python floors (>=X.Y) against the venv interpreter version and reports a satisfy/violate verdict.', kind: 'policy' },
    { id: 'pm-uv-adapter:record-bridge', name: 'Record bridge', description: 'Writes the .ta/pm-uv.json artifact (project, venv, pins, uv.lock table) so the pipeline can consume the python side.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(uvCommand);
    ctx.registerAnalyzer(uvAnalyzer);
  },
};

export default m;
