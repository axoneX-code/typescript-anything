import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-server-http — `ta mcp-http` serves the MCP surface over the Streamable HTTP
 * transport on node:http: POST bodies are JSON-RPC 2.0 frames (or batches), GET
 * opens an SSE-lite stream, initialize issues an Mcp-Session-Id, and Origin
 * headers are checked against an allowlist before any body is parsed.
 */

const PROTOCOL_VERSION = '2024-11-05';

interface Frame { id?: unknown; method?: unknown; params?: unknown }
interface ToolDef { readonly name: string; readonly description: string; readonly inputSchema: Record<string, unknown> }

const TOOLS: readonly ToolDef[] = [
  { name: 'ta_info', description: 'Report the HTTP transport state: protocol version, live sessions, tool count, progress notifications sent.', inputSchema: { type: 'object', properties: {}, required: [] } },
  { name: 'ta_slow_echo', description: 'Echo a message after N steps, emitting notifications/progress per step for the caller progressToken.', inputSchema: { type: 'object', properties: { message: { type: 'string', description: 'text to echo' }, steps: { type: 'number', description: '1..10 steps' } }, required: ['message'] } },
];

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function hasId(f: Frame): boolean { return f.id !== undefined && Object.prototype.hasOwnProperty.call(f, 'id'); }

/** allowlist entry 'http://localhost' allows any port on that host; '*' allows every origin. */
function matchOrigin(origin: string, entries: readonly string[]): boolean {
  for (const e of entries) {
    if (e === '*') return true;
    let a: URL; let b: URL;
    try { a = new URL(e); b = new URL(origin); } catch { continue; }
    if (a.protocol === b.protocol && a.hostname === b.hostname && (a.port === '' || a.port === b.port)) return true;
  }
  return false;
}

const readBody = (req: IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });

const httpCommand: CommandSpec = {
  name: 'mcp-http',
  summary: 'Run the MCP Streamable-HTTP endpoint: POST JSON-RPC 2.0 frames, SSE-lite GET streams, session ids, origin allowlist.',
  usage: 'ta mcp-http [--port 8787] [--allow-origin http://localhost,https://cli.example]',
  description: 'Serves initialize (issues Mcp-Session-Id), tools/list, tools/call (ta_info, ta_slow_echo with progress notifications), and ping; responses are JSON or SSE frames per the Accept header, GET is an SSE-lite stream, unknown sessions get 404/-32001, un-allowed origins get 403/-32003, DELETE terminates a session.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const port = Number(args.flags.port) || 8787;
    const allowRaw = typeof args.flags['allow-origin'] === 'string' ? String(args.flags['allow-origin']) : '';
    const allowlist = allowRaw ? allowRaw.split(',').map((s) => s.trim()).filter(Boolean) : ['http://localhost', 'https://localhost', 'http://127.0.0.1'];
    const sessions = new Map<string, { createdAt: number }>();
    const sseStreams = new Set<ServerResponse>();
    let progressSent = 0;

    const ok = (id: unknown, result: Record<string, unknown>): Record<string, unknown> => ({ jsonrpc: '2.0', id, result });
    const err = (id: unknown, code: number, message: string): Record<string, unknown> => ({ jsonrpc: '2.0', id, error: { code, message } });
    const fail = (res: ServerResponse, status: number, id: unknown, code: number, message: string): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(err(id, code, message)));
    };
    const sseWrite = (res: ServerResponse, payload: unknown): void => { res.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`); };
    const progressNotify = (token: unknown, progress: number, total: number): void => {
      progressSent++;
      for (const res of sseStreams) sseWrite(res, { jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress, total } });
    };
    const text = (t: string): Record<string, unknown> => ({ content: [{ type: 'text', text: t }], isError: false });

    const callTool = async (params: Record<string, unknown>, id: unknown): Promise<Record<string, unknown>> => {
      const name = typeof params['name'] === 'string' ? params['name'] : '';
      const toolArgs = isObj(params['arguments']) ? params['arguments'] : {};
      if (name === 'ta_info') {
        return ok(id, text(JSON.stringify({ transport: 'streamable-http', protocolVersion: PROTOCOL_VERSION, sessions: sessions.size, tools: TOOLS.length, progressSent })));
      }
      if (name === 'ta_slow_echo') {
        const message = typeof toolArgs['message'] === 'string' ? toolArgs['message'] : '';
        const steps = Math.max(1, Math.min(10, Number(toolArgs['steps']) || 3));
        const token = isObj(params['_meta']) ? params['_meta']['progressToken'] : undefined;
        for (let i = 1; i <= steps; i++) {
          if (token !== undefined) progressNotify(token, i, steps);
          await sleep(25);
        }
        return ok(id, text(`echo: ${message} (${steps} steps)`));
      }
      return err(id, -32602, `unknown tool: ${name || '(missing name)'}`);
    };

    const dispatch = async (frame: Frame): Promise<Record<string, unknown> | null> => {
      const method = typeof frame.method === 'string' ? frame.method : null;
      const id = hasId(frame) ? frame.id : null;
      const params = isObj(frame.params) ? frame.params : {};
      if (method === null) return id !== null ? err(id, -32600, 'invalid request: missing method') : null;
      if (method === 'initialize' && id !== null) {
        return ok(id, {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: 'typescript-anything', version: '1.0.0' },
          instructions: 'streamable-http transport: POST JSON-RPC frames, GET for SSE-lite, DELETE to end a session',
        });
      }
      if (method === 'ping' && id !== null) return ok(id, {});
      if (method === 'tools/list' && id !== null) return ok(id, { tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      if (method === 'tools/call' && id !== null) return await callTool(params, id);
      if (method.startsWith('notifications/')) return null; // notification by definition — never answered
      return id !== null ? err(id, -32601, `method not found: ${method}`) : null;
    };

    const server = createServer(async (req, res) => {
      const url = (req.url ?? '/').split('?')[0] ?? '/';
      if (url !== '/' && url !== '/mcp') { res.writeHead(404).end(); return; }
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : null;
      if (origin !== null && !matchOrigin(origin, allowlist)) return fail(res, 403, null, -32003, `origin '${origin}' not allowed`);
      const sidRaw = req.headers['mcp-session-id'];
      const sid = Array.isArray(sidRaw) ? sidRaw[0] : sidRaw;

      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
        sseStreams.add(res); res.write(': keepalive\n\n');
        sseWrite(res, { jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', logger: 'mcp-http', data: 'sse stream open — server-initiated notifications follow' } });
        const timer = setInterval(() => { try { res.write(': keepalive\n\n'); } catch { /* client gone */ } }, 15000);
        res.on('close', () => { clearInterval(timer); sseStreams.delete(res); });
        return;
      }
      if (req.method === 'DELETE') {
        if (typeof sid === 'string' && sessions.delete(sid)) res.writeHead(204).end();
        else fail(res, 404, null, -32001, 'session not found or terminated');
        return;
      }
      if (req.method !== 'POST') { res.writeHead(405, { allow: 'GET, POST, DELETE' }).end(); return; }
      let frames: unknown;
      try { frames = JSON.parse(await readBody(req)); }
      catch { return fail(res, 400, null, -32700, 'parse error: body is not valid JSON'); }
      const list = (Array.isArray(frames) ? frames : [frames]).filter(isObj);
      if (!list.length) return fail(res, 400, null, -32600, 'invalid request: body is not a JSON-RPC frame or batch');
      // session gate: before initialize, only initialize requests and notifications are served
      if (typeof sid !== 'string' && list.some((f) => hasId(f as Frame) && (f as Frame).method !== 'initialize')) {
        return fail(res, 400, null, -32002, 'initialize required: no mcp-session-id header on this request');
      }
      if (typeof sid === 'string' && !sessions.has(sid)) return fail(res, 404, null, -32001, 'session not found or terminated');
      const newSession = list.some((f) => (f as Frame).method === 'initialize' && hasId(f as Frame)) ? randomUUID() : null;
      if (newSession !== null) sessions.set(newSession, { createdAt: Date.now() });
      const responses: Record<string, unknown>[] = [];
      for (const f of list as Frame[]) {
        const r = await dispatch(f);
        if (r !== null) responses.push(r);
      }
      const wantSse = String(req.headers.accept ?? '').includes('text/event-stream');
      const headers: Record<string, string> = { 'content-type': wantSse ? 'text/event-stream' : 'application/json' };
      if (newSession !== null) headers['mcp-session-id'] = newSession;
      res.writeHead(responses.length ? 200 : 202, headers);
      if (wantSse) { for (const r of responses) sseWrite(res, r); res.end(); }
      else if (responses.length) res.end(JSON.stringify(Array.isArray(frames) ? responses : responses[0]));
      else res.end();
    });

    let stopping = false;
    const shutdown = (): void => {
      if (stopping) return;
      stopping = true;
      for (const s of sseStreams) s.end();
      server.close();
      server.closeAllConnections();
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    const listening = new Promise<void>((resolve, reject) => { server.once('listening', resolve); server.once('error', reject); });
    server.listen(port, '127.0.0.1');
    try { await listening; } catch (err) {
      ctx.log.error(`mcp-http: cannot listen on port ${port} — ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
    server.on('error', () => shutdown());
    ctx.log.info(`mcp-http: listening on http://127.0.0.1:${port} — POST JSON-RPC frames, GET SSE-lite, sessions issued on initialize; Ctrl-C stops`);
    await new Promise<void>((resolve) => server.once('close', resolve));
    ctx.log.info(`mcp-http: server stopped after ${progressSent} progress notification(s)`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-server-http',
  name: 'Streamable HTTP Server',
  category: 'mcp',
  description: 'Runs the MCP surface over the Streamable HTTP transport (ta mcp-http): JSON-RPC 2.0 POST frames or batches, SSE-lite GET streams with progress notifications, Mcp-Session-Id sessions, and an Origin allowlist.',
  keywords: ['mcp', 'http', 'sse', 'json-rpc', 'transport', 'session'],
  features: [
    { id: 'mcp-server-http:http-post', name: 'HTTP POST JSON-RPC', description: 'Every POST body is one JSON-RPC 2.0 frame or a batch array; initialize, tools/list, tools/call, and ping answer as protocol-shaped results while malformed bodies answer -32700 and missing methods -32600.', kind: 'command' },
    { id: 'mcp-server-http:sse-lite', name: 'SSE-lite stream', description: 'GET opens a text/event-stream response with keepalive comments and notifications/message frames; POST responses switch to SSE frames when the request Accept header prefers text/event-stream.', kind: 'command' },
    { id: 'mcp-server-http:session-ids', name: 'Session ids', description: 'initialize issues an opaque Mcp-Session-Id header; pre-initialize requests get -32002, unknown ids get 404/-32001, and DELETE terminates a session with 204.', kind: 'command' },
    { id: 'mcp-server-http:origin-policy', name: 'Origin policy', description: 'Origin headers are matched against an allowlist (--allow-origin, comma-separated; a bare host allows any port; default localhost only) and un-allowed origins receive 403 with a JSON-RPC error body before any parsing.', kind: 'command' },
    { id: 'mcp-server-http:progress-out-of-band', name: 'Out-of-band progress', description: 'ta_slow_echo emits notifications/progress frames carrying the caller progressToken, progress, and total on every open SSE stream while its final result returns in the POST response.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(httpCommand);
  },
};

export default m;
