import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Module, ResolvedConfig } from '../../types.js';

/**
 * mcp-roots-sampling — client capability descriptors: workspace roots are
 * advertised roots/list-shaped (file:// URIs from the resolved root plus any
 * config.raw.mcpRoots extras), sampling requests are built protocol-shaped
 * (sampling/createMessage with messages/systemPrompt/maxTokens) and gated by
 * a policy (empty prompt, maxTokens bounds, enabled flag, auto-approve
 * decision), and elicit-lite emits an elicitation/create request with a
 * boolean-consent schema. `ta mcp-capabilities` prints the whole document.
 */

interface RootDef { uri: string; name: string }

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

/** roots/list-shaped roots: the workspace root plus configured extra roots. */
function buildRoots(config: ResolvedConfig): RootDef[] {
  const roots: RootDef[] = [{ uri: pathToFileURL(config.root).href, name: 'workspace root' }];
  const raw = isObj(config.raw['mcpRoots']) ? config.raw['mcpRoots'] : null;
  const extras = Array.isArray(raw) ? raw.filter((r): r is string => typeof r === 'string') : [];
  for (const e of extras) roots.push({ uri: pathToFileURL(path.resolve(config.root, e)).href, name: e });
  return roots;
}

/** A protocol-shaped sampling/createMessage request for the client's LLM. */
function buildSamplingRequest(id: number, prompt: string, opts: { system?: string; maxTokens?: number } = {}): Record<string, unknown> {
  const params: Record<string, unknown> = {
    messages: [{ role: 'user', content: { type: 'text', text: prompt } }],
    maxTokens: opts.maxTokens ?? 1024,
  };
  if (opts.system !== undefined) params['systemPrompt'] = opts.system;
  return { jsonrpc: '2.0', id, method: 'sampling/createMessage', params };
}

interface SamplingPolicy { enabled: boolean; maxTokensCap: number; autoApprove: boolean }

function readPolicy(config: ResolvedConfig): SamplingPolicy {
  const raw = isObj(config.raw['mcpSampling']) ? config.raw['mcpSampling'] : {};
  return {
    enabled: raw['enabled'] === false ? false : true,
    maxTokensCap: typeof raw['maxTokensCap'] === 'number' ? raw['maxTokensCap'] : 4096,
    autoApprove: raw['autoApprove'] === false ? false : true,
  };
}

/** Policy gate over a sampling request: {ok, reason, decision} — never throws. */
function checkSamplingPolicy(req: Record<string, unknown>, policy: SamplingPolicy): { ok: boolean; reason: string; decision: string } {
  const params = isObj(req['params']) ? req['params'] : {};
  const maxTokens = typeof params['maxTokens'] === 'number' ? params['maxTokens'] : 0;
  const messages = Array.isArray(params['messages']) ? params['messages'] : [];
  const first = messages.length > 0 && isObj(messages[0]) ? messages[0] : null;
  const text = first !== null && isObj(first['content']) && typeof (first['content'] as Record<string, unknown>)['text'] === 'string'
    ? String((first['content'] as Record<string, unknown>)['text']) : '';
  if (!policy.enabled) return { ok: false, reason: 'sampling disabled by policy (mcpSampling.enabled=false)', decision: 'reject' };
  if (text.trim().length === 0) return { ok: false, reason: 'sampling prompt must not be empty', decision: 'reject' };
  if (!Number.isInteger(maxTokens) || maxTokens < 1) return { ok: false, reason: `maxTokens must be an integer >= 1, got ${maxTokens}`, decision: 'reject' };
  if (maxTokens > policy.maxTokensCap) return { ok: false, reason: `maxTokens ${maxTokens} exceeds policy cap ${policy.maxTokensCap}`, decision: 'reject' };
  return { ok: true, reason: `within policy (maxTokens <= ${policy.maxTokensCap})`, decision: policy.autoApprove ? 'auto-approve' : 'ask-user' };
}

/** elicit-lite: an elicitation/create request with a boolean-consent schema. */
function buildElicitation(id: number, message: string): Record<string, unknown> {
  return {
    jsonrpc: '2.0', id, method: 'elicitation/create',
    params: {
      message,
      requestedSchema: { type: 'object', properties: { confirm: { type: 'boolean', description: 'Proceed with the suggested porting batch?' } }, required: ['confirm'] },
    },
  };
}

const capabilitiesCommand: CommandSpec = {
  name: 'mcp-capabilities',
  summary: 'Advertise client-facing MCP capabilities: workspace roots, a policy-checked sampling request, and an elicit-lite consent request.',
  usage: 'ta mcp-capabilities [--json]',
  description: 'Builds the roots/list-shaped workspace roots (file:// URIs), a sampling/createMessage request carrying a live registry summary, the sampling policy verdict (enabled, maxTokens bounds, auto-approve decision), and an elicitation/create request with a boolean-consent schema; --json emits the full protocol-shaped document.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const roots = buildRoots(ctx.config);
    const policy = readPolicy(ctx.config);
    const prompt = `Summarize the typescript-anything registry (${ctx.app.registry.modules.length} modules, ${ctx.app.registry.features.length} features) for an MCP client in one paragraph.`;
    const sampling = buildSamplingRequest(1, prompt, { system: 'You are a concise codebase analyst.', maxTokens: 512 });
    const verdict = checkSamplingPolicy(sampling, policy);
    const elicitation = buildElicitation(2, 'Approve the next porting batch (8 files, types-only mode)?');
    const elicitationMessage = String((elicitation['params'] as Record<string, unknown>)['message']);
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({
        roots: { method: 'roots/list', roots },
        sampling: { request: sampling, policy: { ...policy }, verdict },
        elicitation: { request: elicitation },
      }, null, 2) + '\n');
      return 0;
    }
    ctx.log.table(roots.map((r) => ({ capability: 'roots/list', uri: r.uri, name: r.name })));
    ctx.log.table([
      { capability: 'sampling/createMessage', maxTokens: (sampling['params'] as Record<string, unknown>)['maxTokens'], promptChars: prompt.length, verdict: verdict.ok ? verdict.decision : `reject — ${verdict.reason}` },
      { capability: 'elicitation/create', messageChars: elicitationMessage.length, schema: 'confirm: boolean (required)' },
    ]);
    ctx.log.info(`mcp-capabilities: ${roots.length} root(s); sampling policy ${verdict.ok ? `approved (${verdict.reason})` : `rejected — ${verdict.reason}`}; elicit-lite consent schema ready`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-roots-sampling',
  name: 'Roots & Sampling',
  category: 'mcp',
  description: 'Advertises client-facing MCP capabilities (ta mcp-capabilities): roots/list-shaped workspace roots with file:// URIs, protocol-shaped sampling/createMessage requests gated by a policy, and elicit-lite elicitation/create consent requests.',
  keywords: ['mcp', 'roots', 'sampling', 'elicitation', 'capabilities', 'policy'],
  features: [
    { id: 'mcp-roots-sampling:workspace-roots', name: 'Workspace roots', description: 'buildRoots() advertises roots/list-shaped roots — the resolved project root as a file:// URI plus every extra root configured under config.raw.mcpRoots.', kind: 'utility' },
    { id: 'mcp-roots-sampling:sampling-descriptor', name: 'Sampling descriptor', description: 'buildSamplingRequest() emits the sampling/createMessage request frame with messages[{role,content:{type:\'text\'}}], systemPrompt, and maxTokens, carrying a live registry summary as the prompt.', kind: 'utility' },
    { id: 'mcp-roots-sampling:sampling-policy', name: 'Sampling policy', description: 'checkSamplingPolicy() rejects disabled sampling, empty prompts, and maxTokens outside [1, cap] (cap from config.raw.mcpSampling.maxTokensCap, default 4096) and otherwise approves with an auto-approve or ask-user decision.', kind: 'policy' },
    { id: 'mcp-roots-sampling:elicit-lite', name: 'Elicit-lite', description: 'buildElicitation() emits the elicitation/create request with a requestedSchema of one required boolean confirm field, ready for user-consent flows.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(capabilitiesCommand);
  },
};

export default m;
