import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-oauth-descriptor — `ta oauth-meta` emits an RFC8414-style OAuth 2.0
 * authorization-server metadata document for a protected MCP server: issuer
 * plus authorize/token/register endpoints derived from --base-url, a scope
 * catalog derived from the MCP method families (tools/resources/prompts/
 * logging/...), response and grant types, and a TTL stamp
 * (ta.ttlSeconds + ta.expiresAt) so clients refetch before expiry.
 * The document lands in .ta/oauth-metadata.json.
 */

const METHOD_SCOPES: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['tools', ['mcp:tools', 'mcp:tools/call']],
  ['resources', ['mcp:resources', 'mcp:read']],
  ['prompts', ['mcp:prompts', 'mcp:read']],
  ['logging', ['mcp:admin']],
  ['sampling', ['mcp:sampling']],
  ['elicitation', ['mcp:elicit']],
];

function buildScopes(): string[] {
  const scopes = new Set<string>();
  for (const [, list] of METHOD_SCOPES) for (const s of list) scopes.add(s);
  return [...scopes].sort();
}

function clampTtl(raw: unknown): number {
  const n = typeof raw === 'string' ? Number(raw) : typeof raw === 'number' ? raw : 0;
  return Number.isFinite(n) && n >= 60 ? Math.floor(n) : 3600;
}

interface MetadataDoc extends Record<string, unknown> {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  scopes_supported: string[];
  response_types_supported: string[];
  response_modes_supported: string[];
  grant_types_supported: string[];
  token_endpoint_auth_methods_supported: string[];
  resource: string;
  ta: { ttlSeconds: number; expiresAt: string };
}

/** RFC8414-style metadata bound to one base URL and TTL. */
function buildMetadata(baseUrl: string, ttlSeconds: number): MetadataDoc {
  const issuedAt = Date.now();
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/authorize`,
    token_endpoint: `${baseUrl}/token`,
    registration_endpoint: `${baseUrl}/register`,
    scopes_supported: buildScopes(),
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic'],
    resource: baseUrl,
    ta: { ttlSeconds, expiresAt: new Date(issuedAt + ttlSeconds * 1000).toISOString() },
  };
}

const oauthCommand: CommandSpec = {
  name: 'oauth-meta',
  summary: 'Emit RFC8414-style OAuth metadata for a protected MCP server to .ta/oauth-metadata.json.',
  usage: 'ta oauth-meta [--base-url http://localhost:8787] [--ttl 3600] [--json]',
  description: 'Builds the authorization-server metadata document (issuer, authorize/token/register endpoints, scope catalog derived from MCP method families, response/grant types, auth methods, resource indicator) with a TTL stamp, writes it to the artifacts dir, and prints a field table or the full JSON with --json.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const baseUrl = typeof args.flags['base-url'] === 'string' ? String(args.flags['base-url']).replace(/\/+$/, '') : 'http://localhost:8787';
    const ttl = clampTtl(args.flags.ttl);
    const doc = buildMetadata(baseUrl, ttl);
    const outPath = path.join(ctx.config.artifactsDir, 'oauth-metadata.json');
    try {
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    } catch (err) {
      ctx.log.error(`oauth-meta: cannot write ${outPath} — ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify(doc, null, 2) + '\n');
      return 0;
    }
    ctx.log.table([
      { field: 'issuer', value: doc.issuer },
      { field: 'authorization_endpoint', value: doc.authorization_endpoint },
      { field: 'token_endpoint', value: doc.token_endpoint },
      { field: 'registration_endpoint', value: doc.registration_endpoint },
      { field: 'grant_types_supported', value: doc.grant_types_supported.join(', ') },
      { field: 'token_endpoint_auth_methods', value: doc.token_endpoint_auth_methods_supported.join(', ') },
      { field: 'scopes_supported', value: `${doc.scopes_supported.length} scopes` },
      { field: 'resource', value: doc.resource },
      { field: 'ta.expiresAt', value: doc.ta.expiresAt },
    ]);
    ctx.log.info(`oauth-meta: wrote ${outPath} — ${doc.scopes_supported.length} scopes (${doc.scopes_supported.join(' ')}), ttl ${doc.ta.ttlSeconds}s`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-oauth-descriptor',
  name: 'OAuth Descriptor',
  category: 'mcp',
  description: 'Emits RFC8414-style OAuth 2.0 authorization-server metadata for protected MCP servers (ta oauth-meta): issuer and authorize/token/register endpoints, an MCP-method-derived scope catalog, response and grant types, and a TTL stamp with expiresAt.',
  keywords: ['oauth', 'rfc8414', 'metadata', 'scopes', 'endpoints', 'mcp'],
  features: [
    { id: 'mcp-oauth-descriptor:metadata-emit', name: 'Metadata emit', description: 'Writes .ta/oauth-metadata.json with the RFC8414-shaped fields (issuer, authorization/token/registration endpoints, response_types, response_modes, grant_types, token_endpoint_auth_methods, resource indicator).', kind: 'command' },
    { id: 'mcp-oauth-descriptor:scope-catalog', name: 'Scope catalog', description: 'scopes_supported is derived from the MCP method families via the METHOD_SCOPES map — tools→mcp:tools + mcp:tools/call, resources→mcp:resources + mcp:read, logging→mcp:admin, … — deduped and sorted.', kind: 'command' },
    { id: 'mcp-oauth-descriptor:endpoint-map', name: 'Endpoint map', description: 'authorize/token/register endpoints are derived from --base-url (default http://localhost:8787), which also fills issuer and the RFC8709-style resource field.', kind: 'command' },
    { id: 'mcp-oauth-descriptor:ttl-stamp', name: 'TTL stamp', description: '--ttl (default 3600s, clamped to a 60s floor) produces ta.ttlSeconds and ta.expiresAt as an RFC3339 timestamp so clients can re-fetch the descriptor before it expires.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(oauthCommand);
  },
};

export default m;
