import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module, ResolvedConfig } from '../../types.js';

/**
 * mcp-resource-registry — `ta resources` exposes the pipeline's own
 * artifacts as MCP resources: a ta:// URI catalog (resources/list shaped),
 * artifact-backed reads (cases.jsonl, REPORT.md, analysis/gate/diff), a
 * resolved-config resource, and resources/read-shaped responses
 * ({contents:[{uri,mimeType,text}]}) with a -32602 error frame for URIs that
 * are not in the registry.
 */

interface ResourceSpec { uri: string; name: string; description: string; mimeType: string; artifact: string | null }

const STATIC_RESOURCES: readonly ResourceSpec[] = [
  { uri: 'ta://analysis', name: 'Project analysis', description: 'File inventory: totals, JS vs TS split, lines, findings.', mimeType: 'text/markdown', artifact: 'analysis.json' },
  { uri: 'ta://cases', name: 'Recorded cases', description: 'Case count, distinct units, and error-case share from cases.jsonl.', mimeType: 'text/markdown', artifact: 'cases.jsonl' },
  { uri: 'ta://report', name: 'Latest report', description: 'Head of the generated REPORT.md plus its line/byte totals.', mimeType: 'text/markdown', artifact: 'REPORT.md' },
  { uri: 'ta://gate', name: 'Gate verdict', description: 'Overall gate verdict and per-check pass/fail/warn/skip counts.', mimeType: 'text/markdown', artifact: 'gate.json' },
  { uri: 'ta://diff', name: 'Parity verdict', description: 'equal/divergent/error counts of the proof diff.', mimeType: 'text/markdown', artifact: 'diff.json' },
  { uri: 'ta://config', name: 'Resolved config', description: 'The resolved pipeline configuration this run used.', mimeType: 'text/markdown', artifact: null },
];

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function num(v: unknown): number { return typeof v === 'number' ? v : 0; }

async function readTextIfPresent(file: string): Promise<string | null> {
  try { return await fsp.readFile(file, 'utf8'); } catch { return null; }
}

function summarizeConfig(c: ResolvedConfig): string {
  return [
    `root: ${c.root}`,
    `entry: ${c.entry}`,
    `artifactsDir: ${c.artifactsDir}`,
    `record: ${c.record.cases} cases (maxDepth ${c.record.maxDepth}, maxWidth ${c.record.maxWidth}, maxString ${c.record.maxString})`,
    `diff: profile '${c.diff.profile}' (relEps ${c.diff.floatRelEps}, keyOrder ${c.diff.ignoreKeyOrder ? 'ignored' : 'strict'}, NaN==NaN ${c.diff.nanEquals ? 'yes' : 'no'})`,
    `gate: failOn ${c.gate.failOn.join('|') || '(none)'}${c.gate.typecheck ? ' + typecheck' : ''}${c.gate.tests ? ' + tests' : ''}`,
    `port: mode '${c.port.mode}'${c.port.outDir ? ` → ${c.port.outDir}` : ''}`,
  ].join('\n');
}

/** One resources/read body for a registered ta:// URI (never throws). */
async function readResource(ctx: CliContext, spec: ResourceSpec): Promise<string> {
  const dir = ctx.config.artifactsDir;
  if (spec.uri === 'ta://config') return summarizeConfig(ctx.config);
  const file = spec.artifact !== null ? path.join(dir, spec.artifact) : '';
  if (spec.uri === 'ta://report') {
    const text = await readTextIfPresent(file);
    if (text === null) return 'not yet recorded — run `ta report` first';
    const lines = text.split('\n');
    return `${lines.length} lines / ${text.length} bytes total; first ${Math.min(25, lines.length)} lines:\n\n${lines.slice(0, 25).join('\n')}`;
  }
  if (spec.uri === 'ta://cases') {
    const text = await readTextIfPresent(file);
    if (text === null) return 'not yet recorded — run `ta record` first';
    const rows = text.split('\n').filter((l) => l.trim() !== '').map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }).filter(isObj);
    const units = new Set(rows.map((r) => String(r['unit'] ?? '')));
    const threw = rows.filter((r) => r['error'] !== undefined).length;
    return `${rows.length} cases across ${units.size} unit(s); ${threw} error case(s); source: ${file}`;
  }
  const raw = await readTextIfPresent(file);
  if (raw === null) return `not yet recorded — run the pipeline step that writes ${spec.artifact ?? 'this resource'}`;
  let parsed: unknown = null;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  const d = isObj(parsed) ? parsed : {};
  if (spec.uri === 'ta://analysis') {
    const f = isObj(d['files']) ? d['files'] : {};
    const findings = Array.isArray(d['findings']) ? d['findings'].length : 0;
    return `${num(f['total'])} files (${num(f['typescript'])} TS / ${num(f['javascript'])} JS), ${num(f['lines'])} lines, ${findings} findings`;
  }
  if (spec.uri === 'ta://gate') {
    const checks = Array.isArray(d['checks']) ? d['checks'].length : 0;
    return `${d['passed'] === true ? 'PASSED' : 'FAILED'} — ${checks} checks, duration ${num(d['durationMs'])}ms`;
  }
  if (spec.uri === 'ta://diff') {
    return `${num(d['equal'])}/${num(d['total'])} equal, ${num(d['divergent'])} divergent, ${num(d['errors'])} errored — verdict: ${num(d['divergent']) + num(d['errors']) === 0 ? 'PARITY PROVEN' : 'PARITY NOT PROVEN'}`;
  }
  return 'static resource (registry-backed)';
}

const resourcesCommand: CommandSpec = {
  name: 'resources',
  summary: 'Print the ta:// MCP resource catalog with live artifact state, or read one resource with --uri.',
  usage: 'ta resources [--json] [--uri ta://cases]',
  description: 'Lists every ta:// resource (uri, name, mimeType, live summary) as a table; --json emits the resources/list shape {resources:[{uri,name,description,mimeType}]}; --uri emits the resources/read shape {contents:[{uri,mimeType,text}]} for a registered URI and a -32602 error frame for anything else.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const uriFlag = typeof args.flags.uri === 'string' ? args.flags.uri : null;
    if (uriFlag !== null) {
      const spec = STATIC_RESOURCES.find((r) => r.uri === uriFlag) ?? null;
      if (spec === null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 7, error: { code: -32602, message: `unknown resource uri: ${uriFlag}`, data: { known: STATIC_RESOURCES.map((r) => r.uri) } } }, null, 2) + '\n');
        ctx.log.error(`resources: unknown uri '${uriFlag}' — known: ${STATIC_RESOURCES.map((r) => r.uri).join(', ')}`);
        return 1;
      }
      const text = await readResource(ctx, spec);
      process.stdout.write(JSON.stringify({ contents: [{ uri: spec.uri, mimeType: spec.mimeType, text }] }, null, 2) + '\n');
      return 0;
    }
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({ resources: STATIC_RESOURCES.map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })) }, null, 2) + '\n');
      return 0;
    }
    const rows: Record<string, unknown>[] = [];
    for (const spec of STATIC_RESOURCES) rows.push({ uri: spec.uri, name: spec.name, mimeType: spec.mimeType, live: (await readResource(ctx, spec)).split('\n')[0] });
    ctx.log.table(rows);
    ctx.log.info(`${STATIC_RESOURCES.length} MCP resources under the ta:// scheme — read one with \`ta resources --uri <uri>\``);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-resource-registry',
  name: 'Resource Registry',
  category: 'mcp',
  description: 'Exposes pipeline artifacts as MCP resources (ta resources): a ta:// URI catalog, live artifact-backed reads (cases, report, analysis, gate, diff), a resolved-config resource, and resources/read-shaped responses with -32602 for unknown URIs.',
  keywords: ['mcp', 'resources', 'uri', 'artifacts', 'registry'],
  features: [
    { id: 'mcp-resource-registry:uri-list', name: 'URI list', description: 'The ta:// catalog is emitted in the resources/list shape {resources:[{uri,name,description,mimeType}]} via --json, one row per resource.', kind: 'command' },
    { id: 'mcp-resource-registry:cases-resource', name: 'Cases resource', description: 'ta://cases summarizes cases.jsonl live: case count, distinct units, error-case share — or "not yet recorded" before `ta record`.', kind: 'command' },
    { id: 'mcp-resource-registry:reports-resource', name: 'Reports resource', description: 'ta://report reads REPORT.md when present and returns its head plus line/byte totals, so clients can preview the latest proof report.', kind: 'command' },
    { id: 'mcp-resource-registry:config-resource', name: 'Config resource', description: 'ta://config renders the resolved pipeline config (root, entry, artifactsDir, record/diff/gate/port settings) without touching disk.', kind: 'command' },
    { id: 'mcp-resource-registry:read-protocol', name: 'Read protocol', description: '--uri returns the resources/read shape {contents:[{uri,mimeType,text}]} for registered URIs and a JSON-RPC -32602 frame listing known URIs otherwise.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(resourcesCommand);
  },
};

export default m;
