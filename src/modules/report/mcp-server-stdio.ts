import * as readline from 'node:readline';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { buildMcpTools, type McpToolDef } from './mcp-tools-registry.js';

const PROTOCOL_VERSION = '2024-11-05';

interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const mcpCommand: CommandSpec = {
  name: 'mcp',
  summary: 'Run the typescript-anything MCP server — JSON-RPC 2.0 over stdio (initialize, tools/list, tools/call, ping).',
  description:
    'Serves the six ta_* tools over the Model Context Protocol: each stdin line is one JSON-RPC 2.0 frame; responses (initialize handshake, tools/list, tools/call results, ping) go to stdout as single-line JSON. Malformed lines are ignored, notifications get no reply, and the server exits cleanly when stdin closes. Diagnostics go to stderr so the JSON stream stays clean.',
  usage: 'ta mcp',
  run: async (_args, ctx: CliContext) => {
    const tools: McpToolDef[] = buildMcpTools(ctx.app);
    const byName = new Map(tools.map((t) => [t.name, t]));

    const write = (payload: Record<string, unknown>): void => {
      process.stdout.write(JSON.stringify(payload) + '\n');
    };
    const respond = (id: unknown, result: Record<string, unknown>): void => {
      write({ jsonrpc: '2.0', id, result });
    };
    const respondError = (id: unknown, code: number, message: string): void => {
      write({ jsonrpc: '2.0', id, error: { code, message } });
    };

    process.stderr.write(`[mcp] typescript-anything server ready — ${tools.length} tools, protocol ${PROTOCOL_VERSION}\n`);

    const inflight: Array<Promise<void>> = [];
    const handleCall = (id: unknown, params: unknown): void => {
      const job = (async (): Promise<void> => {
        const p = isPlainObject(params) ? params : {};
        const name = typeof p.name === 'string' ? p.name : '';
        const tool = byName.get(name);
        if (!tool) {
          respondError(id, -32602, `unknown tool: ${name || '(missing name)'}`);
          return;
        }
        const args = isPlainObject(p.arguments) ? p.arguments : {};
        try {
          const text = await tool.handler(args);
          respond(id, { content: [{ type: 'text', text }], isError: false });
        } catch (err) {
          respondError(id, -32603, `tool '${name}' failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      })();
      inflight.push(job);
    };

    const dispatch = (msg: JsonRpcMessage): void => {
      const hasId = msg.id !== undefined && Object.prototype.hasOwnProperty.call(msg, 'id');
      const method = typeof msg.method === 'string' ? msg.method : null;
      if (!method) {
        if (hasId) respondError(msg.id, -32600, 'invalid request: missing method');
        return;
      }
      switch (method) {
        case 'initialize':
          if (hasId) {
            respond(msg.id, {
              protocolVersion: PROTOCOL_VERSION,
              capabilities: { tools: {} },
              serverInfo: { name: 'typescript-anything', version: '1.0.0' },
            });
          }
          return;
        case 'notifications/initialized':
          return; // notification by definition — never answered
        case 'tools/list':
          if (hasId) {
            respond(msg.id, {
              tools: tools.map((t) => ({
                name: t.name,
                description: t.description,
                inputSchema: t.inputSchema,
              })),
            });
          }
          return;
        case 'tools/call':
          if (hasId) handleCall(msg.id, msg.params);
          return;
        case 'ping':
          if (hasId) respond(msg.id, {});
          return;
        default:
          if (hasId) respondError(msg.id, -32601, `method not found: ${method}`);
      }
    };

    const rl = readline.createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity });
    const closed = new Promise<void>((resolve) => {
      rl.on('close', () => resolve());
    });
    rl.on('line', (raw) => {
      const line = raw.trim();
      if (!line) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        return; // malformed frame — ignored per MCP stdio transport
      }
      if (!isPlainObject(parsed)) return; // batches/non-objects are not used by this server
      dispatch(parsed as JsonRpcMessage);
    });

    await closed;
    // stdin closed — flush any in-flight tools/call responses before exiting
    // (bounded by 1000ms so a hung tool cannot keep the server alive).
    if (inflight.length) {
      const flush = Promise.allSettled(inflight).then(() => undefined);
      const timeout = new Promise<void>((resolve) => { setTimeout(() => resolve(), 1000); });
      await Promise.race([flush, timeout]);
    }
    process.stderr.write('[mcp] stdin closed — server exiting\n');
    return 0;
  },
};

const m: Module = {
  id: 'mcp-server-stdio',
  name: 'MCP Stdio Server',
  category: 'report',
  description: 'Runs the engine as a Model Context Protocol server over stdio: JSON-RPC 2.0 framing, initialize handshake, the six ta_* tools, and ping — nothing else ever touches stdout.',
  keywords: ['mcp', 'json-rpc', 'stdio', 'server', 'model-context-protocol', 'ai'],
  features: [
    { id: 'mcp-server-stdio:jsonrpc-stdio', name: 'JSON-RPC over stdio', description: 'One JSON-RPC 2.0 frame per stdin line (node:readline interface, crlfDelay tolerant); every reply is a single-line JSON object on stdout, diagnostics go to stderr, and malformed lines are silently ignored.', kind: 'command' },
    { id: 'mcp-server-stdio:initialize-handshake', name: 'Initialize handshake', description: 'initialize returns protocolVersion 2024-11-05, capabilities {tools:{}}, and serverInfo {name, version}; notifications/initialized is acknowledged with no response, exactly as the spec requires.', kind: 'command' },
    { id: 'mcp-server-stdio:tools-list', name: 'Tools list', description: 'tools/list responds with the six ta_* tool descriptors (name, description, inputSchema) built from the live registry by buildMcpTools.', kind: 'command' },
    { id: 'mcp-server-stdio:tools-call', name: 'Tools call', description: 'tools/call dispatches by name with validated arguments and returns {content:[{type:\'text\',text}], isError:false}; unknown tools answer -32602 and handler crashes answer -32603.', kind: 'command' },
    { id: 'mcp-server-stdio:ping-respond', name: 'Ping respond', description: 'ping answers with an empty result object so clients can liveness-check the server; stdin close ends the process with exit code 0.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(mcpCommand);
  },
};

export default m;
