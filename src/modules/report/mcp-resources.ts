import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, readJsonl } from '../../util.js';

interface ResourceSpec {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  artifact: string | null;
}

const STATIC_RESOURCES: ResourceSpec[] = [
  { uri: 'ta://analysis', name: 'Project analysis', description: 'File inventory: totals, JS vs TS split, lines, exports, analyzer findings.', mimeType: 'text/markdown', artifact: 'analysis.json' },
  { uri: 'ta://cases/stats', name: 'Record stats', description: 'Case count, distinct units, top units by recorded cases, error-case share.', mimeType: 'text/markdown', artifact: 'cases.jsonl' },
  { uri: 'ta://gate', name: 'Gate report', description: 'Overall gate verdict plus per-check pass/fail/warn/skip status.', mimeType: 'text/markdown', artifact: 'gate.json' },
  { uri: 'ta://diff', name: 'Diff report', description: 'Parity verdict with equal/divergent/error counts and per-case reasons.', mimeType: 'text/markdown', artifact: 'diff.json' },
];

function categoryResources(ctx: CliContext): ResourceSpec[] {
  return ctx.app.registry.categories
    .filter((c) => c.count > 0)
    .map((c) => ({
      uri: `ta://features/${c.name}`,
      name: `${c.name} features`,
      description: `${c.features} feature(s) across ${c.count} module(s) in the '${c.name}' category.`,
      mimeType: 'text/markdown',
      artifact: null,
    }));
}

async function liveRead(ctx: CliContext, artifact: string | null): Promise<string> {
  const ta = ctx.config.artifactsDir;
  if (artifact === 'analysis.json') {
    const a = (await readJson(path.join(ta, 'analysis.json'))) as { files?: { total?: number; typescript?: number; javascript?: number; lines?: number }; findings?: unknown[] } | null;
    if (!a) return 'not yet recorded';
    return `${a.files?.total ?? 0} files (${a.files?.typescript ?? 0} TS / ${a.files?.javascript ?? 0} JS), ${a.files?.lines ?? 0} lines, ${Array.isArray(a.findings) ? a.findings.length : 0} findings`;
  }
  if (artifact === 'cases.jsonl') {
    const rows = (await readJsonl(path.join(ta, 'cases.jsonl'))).filter((r) => (r as { unit?: string }).unit);
    if (!rows.length) return 'not yet recorded';
    return `${rows.length} cases across ${new Set(rows.map((r) => (r as { unit: string }).unit)).size} unit(s)`;
  }
  if (artifact === 'gate.json') {
    const g = (await readJson(path.join(ta, 'gate.json'))) as { passed?: boolean; checks?: Array<{ status: string }> } | null;
    if (!g) return 'not yet recorded';
    const failing = (g.checks ?? []).filter((c) => c.status !== 'pass').length;
    return `${g.passed ? 'PASSED' : 'FAILED'} — ${g.checks?.length ?? 0} checks, ${failing} not passing`;
  }
  if (artifact === 'diff.json') {
    const d = (await readJson(path.join(ta, 'diff.json'))) as { equal?: number; total?: number; divergent?: number; errors?: number } | null;
    if (!d) return 'not yet recorded';
    return `${d.equal ?? 0}/${d.total ?? 0} equal, ${d.divergent ?? 0} divergent, ${d.errors ?? 0} errored`;
  }
  return 'static resource (registry-backed)';
}

const mcpResourcesCommand: CommandSpec = {
  name: 'mcp-resources',
  summary: 'Print the MCP resource catalog (ta:// URIs) with live artifact state per resource.',
  description:
    'Lists MCP-style resources: ta://analysis, ta://cases/stats, ta://gate, ta://diff, and one ta://features/{category} per populated category — every entry carries a description, mimeType text/markdown, and a live-read column showing the current artifact contents summary when the file exists (or "not yet recorded").',
  usage: 'ta mcp-resources [--json]',
  run: async (args, ctx: CliContext) => {
    const resources: ResourceSpec[] = [...STATIC_RESOURCES, ...categoryResources(ctx)];
    if (args.flags.json === true) {
      const rows = [];
      for (const r of resources) {
        rows.push({ uri: r.uri, name: r.name, description: r.description, mimeType: r.mimeType, live: await liveRead(ctx, r.artifact) });
      }
      process.stdout.write(JSON.stringify({ resources: rows }, null, 2) + '\n');
      return 0;
    }
    const rows = [];
    for (const r of resources) {
      rows.push({ uri: r.uri, name: r.name, mimeType: r.mimeType, live: await liveRead(ctx, r.artifact) });
    }
    ctx.log.table(rows);
    ctx.log.info(`${resources.length} MCP resources — uri scheme ta://, mime text/markdown; serve with \`ta mcp\``);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-resources',
  name: 'MCP Resources',
  category: 'report',
  description: 'Prints the MCP resource catalog — ta:// artifact URIs plus per-category feature URIs — with descriptions, text/markdown mime types, and live artifact summaries.',
  keywords: ['mcp', 'resources', 'uri', 'catalog', 'artifacts'],
  features: [
    { id: 'mcp-resources:uri-scheme', name: 'ta:// URI scheme', description: 'Every resource is addressed under the ta:// scheme: ta://analysis, ta://cases/stats, ta://gate, ta://diff, and ta://features/{category} for each populated registry category.', kind: 'command' },
    { id: 'mcp-resources:resource-list', name: 'Resource list', description: 'ta mcp-resources prints one catalog row per resource (uri, name, mimeType, live state) as an aligned table — or a structured JSON array with descriptions under --json.', kind: 'command' },
    { id: 'mcp-resources:mimetype-map', name: 'Mimetype map', description: 'All resources advertise mimeType text/markdown (human-readable evidence summaries), matching the MCP resource contract.', kind: 'utility' },
    { id: 'mcp-resources:live-read', name: 'Live read', description: 'Artifact-backed resources are read at print time: file/line stats from analysis.json, case/unit counts from cases.jsonl, gate verdict, and diff parity counts — "not yet recorded" when the artifact is absent.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(mcpResourcesCommand);
  },
};

export default m;
