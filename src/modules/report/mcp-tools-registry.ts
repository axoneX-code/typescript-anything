import path from 'node:path';
import type { App, Category, CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, readJsonl, nowIso } from '../../util.js';

/** A Model Context Protocol tool definition: name, description, JSON-schema-ish input, and a live handler. */
export interface McpToolDef {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, { readonly type: string; readonly description: string }>;
    readonly required: readonly string[];
  };
  handler(args: Record<string, unknown>): Promise<string>;
}

function num(v: unknown, dflt = 0): number {
  return typeof v === 'number' ? v : dflt;
}

/** Build the six ta_* tool definitions bound to a live App (registry + artifacts). */
export function buildMcpTools(app: App): McpToolDef[] {
  const ta = app.config.artifactsDir;

  const doctor: McpToolDef = {
    name: 'ta_doctor',
    description: 'Self-audit the running engine: registry module/feature counts and validation issues (duplicate ids, broken registrations).',
    inputSchema: {
      type: 'object',
      properties: { verbose: { type: 'boolean', description: 'Include up to 10 issue strings instead of 5.' } },
      required: [],
    },
    handler: async (args): Promise<string> => {
      const registry = app.registry;
      const limit = args.verbose === true ? 10 : 5;
      const issues = registry.issues;
      const lines = [
        `ta doctor @ ${nowIso()}`,
        `registry: ${registry.modules.length} modules / ${registry.features.length} features across ${registry.categories.filter((c) => c.count > 0).length} categories`,
        `validation issues: ${issues.length}`,
      ];
      issues.slice(0, limit).forEach((i, idx) => lines.push(`  ${idx + 1}. ${i}`));
      if (!issues.length) lines.push('  none — registry is clean');
      lines.push(issues.length ? 'verdict: ATTENTION' : 'verdict: PASS');
      return lines.join('\n');
    },
  };

  const analyze: McpToolDef = {
    name: 'ta_analyze',
    description: 'Summarize the project analysis artifact (.ta/analysis.json): file counts, JS vs TS split, lines, exports, findings.',
    inputSchema: {
      type: 'object',
      properties: {},
      required: [],
    },
    handler: async (): Promise<string> => {
      const a = (await readJson(path.join(ta, 'analysis.json'))) as {
        generatedAt?: string;
        files?: { total?: number; code?: number; typescript?: number; javascript?: number; lines?: number; bytes?: number };
        exports?: { functions?: number; classes?: number; values?: number };
        findings?: unknown[];
      } | null;
      if (!a) return 'no analysis artifact — run `ta analyze` first';
      const files = a.files ?? {};
      return [
        `ta analyze @ ${a.generatedAt ?? 'unknown time'}`,
        `files: ${num(files.total)} total, ${num(files.code)} code (${num(files.typescript)} TS / ${num(files.javascript)} JS)`,
        `lines: ${num(files.lines)} (${num(files.bytes)} bytes)`,
        `exports: ${num(a.exports?.functions)} functions / ${num(a.exports?.classes)} classes / ${num(a.exports?.values)} values`,
        `findings: ${Array.isArray(a.findings) ? a.findings.length : 0}`,
      ].join('\n');
    },
  };

  const recordSummary: McpToolDef = {
    name: 'ta_record_summary',
    description: 'Summarize the recorded evidence (.ta/cases.jsonl): case count, distinct units, and the top units by case count.',
    inputSchema: {
      type: 'object',
      properties: { unit: { type: 'string', description: 'Restrict the summary to one unit name.' } },
      required: [],
    },
    handler: async (args): Promise<string> => {
      const rows = (await readJsonl(path.join(ta, 'cases.jsonl'))).filter((r) => (r as { unit?: string }).unit) as Array<{ id: string; unit: string; error?: unknown }>;
      if (!rows.length) return 'no recorded cases — run `ta record` first';
      const filter = typeof args.unit === 'string' ? args.unit : null;
      const scoped = filter ? rows.filter((r) => r.unit === filter) : rows;
      if (!scoped.length) return `no cases recorded for unit '${filter}'`;
      const perUnit = new Map<string, number>();
      const threw = scoped.filter((r) => r.error).length;
      for (const r of scoped) perUnit.set(r.unit, (perUnit.get(r.unit) ?? 0) + 1);
      const top = [...perUnit.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      const lines = [
        `ta record @ ${ta}/cases.jsonl`,
        `cases: ${scoped.length}${filter ? ` for unit '${filter}'` : ` across ${perUnit.size} unit(s)`}`,
        `error cases (original threw): ${threw}`,
        'top units:',
      ];
      top.forEach(([unit, n]) => lines.push(`  ${unit}: ${n} case(s)`));
      return lines.join('\n');
    },
  };

  const diffSummary: McpToolDef = {
    name: 'ta_diff_summary',
    description: 'Summarize the proof verdict (.ta/diff.json): equal/divergent/error counts and optionally the case ids for one status.',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', description: 'List case ids with this status: equal | divergent | error | timeout.' } },
      required: [],
    },
    handler: async (args): Promise<string> => {
      const d = (await readJson(path.join(ta, 'diff.json'))) as {
        total?: number; equal?: number; divergent?: number; errors?: number;
        cases?: Array<{ id: string; status: string; reason?: string }>;
      } | null;
      if (!d) return 'no diff artifact — run `ta diff` first';
      const divergent = num(d.divergent) + num(d.errors);
      const lines = [
        `ta diff: ${num(d.equal)}/${num(d.total)} equal, ${num(d.divergent)} divergent, ${num(d.errors)} errored`,
        `verdict: ${divergent === 0 ? 'PARITY PROVEN' : 'PARITY NOT PROVEN'}`,
      ];
      const status = typeof args.status === 'string' ? args.status : null;
      if (status && d.cases) {
        const matching = d.cases.filter((c) => c.status === status).slice(0, 20);
        if (!matching.length) lines.push(`no cases with status '${status}'`);
        matching.forEach((c) => lines.push(`  ${c.id}${c.reason ? ` — ${c.reason.slice(0, 80)}` : ''}`));
      }
      return lines.join('\n');
    },
  };

  const gateSummary: McpToolDef = {
    name: 'ta_gate_summary',
    description: 'Summarize the quality gate (.ta/gate.json): overall verdict plus per-status check counts and failing check names.',
    inputSchema: {
      type: 'object',
      properties: { verbose: { type: 'boolean', description: 'List every check with its status instead of only failing ones.' } },
      required: [],
    },
    handler: async (args): Promise<string> => {
      const g = (await readJson(path.join(ta, 'gate.json'))) as {
        passed?: boolean; durationMs?: number;
        checks?: Array<{ check: string; status: string; summary: string }>;
      } | null;
      if (!g) return 'no gate artifact — run `ta gate` first';
      const checks = g.checks ?? [];
      const byStatus = new Map<string, number>();
      for (const c of checks) byStatus.set(c.status, (byStatus.get(c.status) ?? 0) + 1);
      const lines = [`ta gate: ${g.passed ? 'PASSED' : 'FAILED'} (${checks.length} checks, ${num(g.durationMs)}ms)`];
      [...byStatus.entries()].forEach(([status, n]) => lines.push(`  ${status}: ${n}`));
      const interesting = args.verbose === true ? checks : checks.filter((c) => c.status === 'fail' || c.status === 'warn' || c.status === 'error');
      interesting.slice(0, 20).forEach((c) => lines.push(`  ${c.status} ${c.check}: ${c.summary.slice(0, 100)}`));
      return lines.join('\n');
    },
  };

  const featureCount: McpToolDef = {
    name: 'ta_feature_count',
    description: 'Count engine capabilities live: total features, per-category counts, and optional feature id listing for one category.',
    inputSchema: {
      type: 'object',
      properties: { category: { type: 'string', description: 'Restrict to one module category (codecs, record, diff, gate, bench, port, runtime, adapters, watch, security, report, fuzz, ai, mcp, kill, swap, state, observ, interop, profile, pm, fw, ci, docs).' } },
      required: [],
    },
    handler: async (args): Promise<string> => {
      const category = typeof args.category === 'string' ? args.category : null;
      if (category) {
        const feats = app.registry.featuresByCategory(category as Category);
        if (!feats.length) return `category '${category}' has no features`;
        const lines = [`ta features in '${category}': ${feats.length}`];
        feats.slice(0, 30).forEach((f) => lines.push(`  ${f.feature.id}`));
        if (feats.length > 30) lines.push(`  … ${feats.length - 30} more`);
        return lines.join('\n');
      }
      const lines = [`ta features: ${app.registry.features.length} across ${app.registry.modules.length} modules`];
      for (const c of app.registry.categories) {
        if (c.count > 0) lines.push(`  ${c.name}: ${c.features} feature(s) in ${c.count} module(s)`);
      }
      return lines.join('\n');
    },
  };

  return [doctor, analyze, recordSummary, diffSummary, gateSummary, featureCount];
}

const mcpToolsCommand: CommandSpec = {
  name: 'mcp-tools',
  summary: 'Print the MCP tool catalog (the six ta_* tools) as a table.',
  description: 'Lists the tools this engine exposes over MCP stdio (ta_doctor … ta_feature_count) with their descriptions and input schema properties.',
  usage: 'ta mcp-tools',
  run: async (_args, ctx: CliContext) => {
    const tools = buildMcpTools(ctx.app);
    const rows = tools.map((t) => ({ tool: t.name, description: t.description, args: Object.keys(t.inputSchema.properties).join(', ') || '—' }));
    ctx.log.table(rows);
    ctx.log.info(`${tools.length} MCP tools available — serve them with \`ta mcp\` (JSON-RPC 2.0 over stdio)`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-tools-registry',
  name: 'MCP Tools Registry',
  category: 'report',
  description: 'Builds the six MCP tool definitions with JSON-schema-ish inputs and live artifact-backed handlers, and prints the catalog via ta mcp-tools.',
  keywords: ['mcp', 'tools', 'json-schema', 'catalog', 'stdio'],
  features: [
    { id: 'mcp-tools-registry:tool-defs', name: 'Tool defs', description: 'buildMcpTools(app) returns six tool definitions — name, description, inputSchema, and an async handler that reads real .ta artifacts or the live registry at call time.', kind: 'utility' },
    { id: 'mcp-tools-registry:schema-map', name: 'Schema map', description: 'Every inputSchema is {type:\'object\', properties:{<name>:{type,description}}, required:[]} — booleans (verbose), strings (unit, status, category) — mirroring the MCP tool input contract.', kind: 'utility' },
    { id: 'mcp-tools-registry:catalog-print', name: 'Catalog print', description: 'ta mcp-tools renders the tool catalog as an aligned console table (tool / description / args) plus a pointer to `ta mcp` for serving them.', kind: 'command' },
    { id: 'mcp-tools-registry:six-tools', name: 'Six tools', description: 'Exactly six tools: ta_doctor, ta_analyze, ta_record_summary, ta_diff_summary, ta_gate_summary, ta_feature_count — each returning plain-text structured content.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(mcpToolsCommand);
  },
};

export default m;
