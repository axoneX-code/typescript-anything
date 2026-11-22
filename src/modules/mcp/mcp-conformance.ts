import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * mcp-conformance — a gate check that self-tests this module's MCP responder
 * end-to-end over raw JSON lines: the initialize handshake (protocolVersion
 * echo, capabilities, serverInfo; unknown client versions get the server's
 * own), tools/list descriptor shape, the JSON-RPC error shapes (-32700 parse,
 * -32600 invalid, -32601 method not found, -32602 invalid params, id echo,
 * notifications never answered), and the pinned protocol version strings.
 */

const SUPPORTED_VERSIONS = ['2024-11-05', '2025-03-26'] as const;
const SERVER_INFO = { name: 'typescript-anything', version: '1.0.0' };

interface ResponderTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: { type: 'object'; properties: Record<string, unknown>; required: readonly string[] };
}

const RESPONDER_TOOLS: readonly ResponderTool[] = [
  { name: 'ta_ping', description: 'Liveness probe: returns the responder protocol version.', inputSchema: { type: 'object', properties: {}, required: [] } },
  { name: 'ta_echo', description: 'Echoes the text argument back as tool content.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
];

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function hasId(msg: Record<string, unknown>): boolean { return msg['id'] !== undefined && Object.prototype.hasOwnProperty.call(msg, 'id'); }

const ok = (id: unknown, result: Record<string, unknown>): Record<string, unknown> => ({ jsonrpc: '2.0', id, result });
const err = (id: unknown, code: number, message: string): Record<string, unknown> => ({ jsonrpc: '2.0', id, error: { code, message } });

/** One raw JSON line in, one JSON-RPC response object out (null for notifications). */
function respond(raw: string): Record<string, unknown> | null {
  let msg: unknown;
  try { msg = JSON.parse(raw); } catch { return err(null, -32700, 'parse error'); }
  if (!isObj(msg)) return err(null, -32600, 'invalid request: not an object');
  const method = typeof msg['method'] === 'string' ? msg['method'] : null;
  const id = hasId(msg) ? msg['id'] : null;
  if (method === null) return id !== null ? err(id, -32600, 'invalid request: missing method') : null;
  const params = isObj(msg['params']) ? msg['params'] : {};
  if (method === 'initialize' && id !== null) {
    const requested = typeof params['protocolVersion'] === 'string' ? params['protocolVersion'] : '';
    const protocolVersion = (SUPPORTED_VERSIONS as readonly string[]).includes(requested) ? requested : SUPPORTED_VERSIONS[0];
    return ok(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: SERVER_INFO });
  }
  if (method === 'notifications/initialized') return null;
  if (method === 'tools/list' && id !== null) {
    return ok(id, { tools: RESPONDER_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
  }
  if (method === 'tools/call' && id !== null) {
    const name = typeof params['name'] === 'string' ? params['name'] : '';
    const toolArgs = isObj(params['arguments']) ? params['arguments'] : {};
    if (name === 'ta_ping') return ok(id, { content: [{ type: 'text', text: `pong ${SUPPORTED_VERSIONS[0]}` }], isError: false });
    if (name === 'ta_echo') {
      const text = typeof toolArgs['text'] === 'string' ? toolArgs['text'] : '';
      return ok(id, { content: [{ type: 'text', text }], isError: false });
    }
    return err(id, -32602, `unknown tool: ${name || '(missing name)'}`);
  }
  if (method.startsWith('notifications/')) return null;
  return id !== null ? err(id, -32601, `method not found: ${method}`) : null;
}

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'warn', summary, details };
}

/** Error code of a JSON-RPC response object, or null when there is no error member. */
function errCode(r: unknown): unknown {
  return isObj(r) && isObj(r['error']) ? (r['error'] as Record<string, unknown>)['code'] : null;
}

const conformanceCheck: GateCheck = {
  id: 'mcp-conformance:surface',
  name: 'MCP surface conformance',
  severity: 'warn',
  description: 'Self-tests the MCP responder protocol surface: initialize handshake, tools/list shape, JSON-RPC error shapes, and pinned protocol versions.',
  run(_gctx: GateContext): CheckResult {
    const id = 'mcp-conformance:surface';
    const failures: string[] = [];
    const details: string[] = [];
    const expect = (label: string, cond: boolean, extra = ''): void => {
      details.push(`${cond ? 'ok' : 'FAIL'}: ${label}${extra ? ` — ${extra}` : ''}`);
      if (!cond) failures.push(label);
    };

    // handshake
    const init = respond(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: SUPPORTED_VERSIONS[0] } }));
    const initRes = isObj(init) && isObj(init['result']) ? init['result'] : {};
    expect('handshake: initialize echoes the requested protocolVersion', initRes['protocolVersion'] === SUPPORTED_VERSIONS[0], String(initRes['protocolVersion']));
    expect('handshake: capabilities declare tools', isObj(initRes['capabilities']) && 'tools' in (initRes['capabilities'] as Record<string, unknown>));
    expect('handshake: serverInfo carries name and version', isObj(initRes['serverInfo']) && typeof (initRes['serverInfo'] as Record<string, unknown>)['name'] === 'string');
    const downgrade = respond(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }));
    const downRes = isObj(downgrade) && isObj(downgrade['result']) ? downgrade['result'] : {};
    expect('handshake: unknown client version downgrades to the server version', downRes['protocolVersion'] === SUPPORTED_VERSIONS[0], String(downRes['protocolVersion']));

    // tools/list shape
    const list = respond(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }));
    const listRes = isObj(list) && isObj(list['result']) ? list['result'] : {};
    const tools = Array.isArray(listRes['tools']) ? listRes['tools'] : [];
    expect('tools/list: returns a tools array', tools.length === RESPONDER_TOOLS.length, `${tools.length} descriptor(s)`);
    const shaped = tools.every((t) => isObj(t) && typeof t['name'] === 'string' && isObj(t['inputSchema']) && (t['inputSchema'] as Record<string, unknown>)['type'] === 'object' && Array.isArray((t['inputSchema'] as Record<string, unknown>)['required']));
    expect('tools/list: every descriptor has name + object inputSchema with required', shaped);

    // error shapes
    expect('errors: malformed JSON answers -32700', errCode(respond('{nope')) === -32700);
    const noMethod = respond('{"jsonrpc":"2.0","id":9}');
    expect('errors: missing method answers -32600 with id echo', isObj(noMethod) && noMethod['id'] === 9 && errCode(noMethod) === -32600);
    const unknown = respond(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'resources/subscribe' }));
    expect('errors: unknown method answers -32601 with id echo', isObj(unknown) && unknown['id'] === 5 && errCode(unknown) === -32601);
    const badTool = respond(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'nope' } }));
    expect('errors: unknown tool answers -32602', errCode(badTool) === -32602);
    expect('errors: notifications are never answered', respond(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })) === null);

    // protocol version pinning
    expect('protocol: pinned versions are calendar-shaped', SUPPORTED_VERSIONS.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)), SUPPORTED_VERSIONS.join(' | '));
    expect('protocol: initialize result carries jsonrpc 2.0 envelope', isObj(init) && init['jsonrpc'] === '2.0');

    if (failures.length > 0) return res(id, 'fail', `MCP surface conformance failed: ${failures.join('; ')}`, details);
    return res(id, 'pass', `MCP surface conforms: handshake, tools/list (${tools.length} descriptors), error shapes, protocol ${SUPPORTED_VERSIONS.join(' / ')}`, details);
  },
};

const m: Module = {
  id: 'mcp-conformance',
  name: 'MCP Conformance',
  category: 'mcp',
  description: 'A gate check that self-tests the MCP protocol surface: initialize handshake with version negotiation, tools/list descriptor shape, JSON-RPC error shapes (-32700/-32600/-32601/-32602 with id echo, notifications unanswered), and pinned protocol version strings.',
  keywords: ['mcp', 'conformance', 'self-test', 'handshake', 'json-rpc', 'gate'],
  features: [
    { id: 'mcp-conformance:handshake', name: 'Handshake conformance', description: 'The check sends initialize over raw JSON lines and asserts protocolVersion echo, capabilities.tools, and serverInfo — and that unknown client versions downgrade to the server\'s pinned version.', kind: 'check' },
    { id: 'mcp-conformance:tools-list-shape', name: 'Tools list shape', description: 'tools/list responses must carry one descriptor per tool, each with name and an object inputSchema including a required array — asserted on the live responder output.', kind: 'check' },
    { id: 'mcp-conformance:error-shapes', name: 'Error shapes', description: 'Malformed JSON answers -32700, missing method -32600, unknown method -32601, unknown tool -32602 — always with the jsonrpc 2.0 envelope and the request id echoed; notifications are never answered.', kind: 'check' },
    { id: 'mcp-conformance:protocol-version', name: 'Protocol version pinning', description: 'The responder pins its supported versions (2024-11-05 / 2025-03-26), validates their calendar shape, and negotiates down unknown client versions instead of crashing.', kind: 'check' },
  ],
  register(ctx) {
    ctx.registerCheck(conformanceCheck);
  },
};

export default m;
