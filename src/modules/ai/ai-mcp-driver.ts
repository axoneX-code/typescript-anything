import { spawn } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import * as readline from 'node:readline';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * ai-mcp-driver — `ta mcp-drive` drives this tool's own MCP server as a
 * client: spawns `node dist/cli.js mcp`, does the initialize handshake over
 * line-delimited JSON-RPC 2.0, lists the ta_* tools, and calls one tool
 * (--tool) or replays a batch of calls (--batch).
 */

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

const REQUEST_TIMEOUT_MS = 15_000;
const GLOBAL_TIMEOUT_MS = 120_000;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

class McpClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly proc: { stdin: { write(s: string): boolean }; stdout: NodeJS.ReadableStream; kill(sig?: NodeJS.Signals): void }) {
    readline.createInterface({ input: this.proc.stdout, terminal: false, crlfDelay: Infinity }).on('line', (raw: string) => {
      const line = raw.trim();
      if (line === '') return;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        return; // not a JSON-RPC frame (server banners live on stderr anyway)
      }
      if (!isPlainObject(msg) || typeof msg['id'] !== 'number') return;
      if (!('result' in msg) && !('error' in msg)) return; // notification from server — ignored
      const p = this.pending.get(msg['id']);
      if (p === undefined) return;
      clearTimeout(p.timer);
      this.pending.delete(msg['id']);
      const err = msg['error'];
      if (isPlainObject(err) && typeof err['message'] === 'string') {
        p.reject(new Error(`code ${String(err['code'])}: ${err['message']}`));
      } else {
        p.resolve(msg['result']);
      }
    });
  }

  private send(payload: Record<string, unknown>): void { this.proc.stdin.write(JSON.stringify(payload) + '\n'); }

  private request(method: string, params?: Record<string, unknown>): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`request '${method}' timed out after ${REQUEST_TIMEOUT_MS}ms`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  async initialize(): Promise<unknown> {
    const result = await this.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'ta-mcp-drive', version: '1.0.0' } });
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return result;
  }

  toolsList(): Promise<unknown> {
    return this.request('tools/list');
  }

  toolCall(name: string, args: Record<string, unknown>): Promise<unknown> {
    return this.request('tools/call', { name, arguments: args });
  }

  close(): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('client closed'));
    }
    this.pending.clear();
    this.proc.kill();
  }
}

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

interface ToolDef { name: string; description?: string }

function toolRows(result: unknown): ToolDef[] {
  const tools = isPlainObject(result) && Array.isArray(result['tools']) ? result['tools'] : [];
  return tools.filter((t) => isPlainObject(t) && typeof t['name'] === 'string')
    .map((t) => ({ name: (t as Record<string, unknown>)['name'] as string, description: typeof (t as Record<string, unknown>)['description'] === 'string' ? (t as Record<string, unknown>)['description'] as string : undefined }));
}

function callText(result: unknown): string {
  if (isPlainObject(result) && Array.isArray(result['content'])) {
    return result['content'].filter(isPlainObject).map((c) => String(c['text'] ?? '')).filter((s) => s !== '').join('\n');
  }
  return JSON.stringify(result) ?? 'null';
}

const mcpDriveCommand: CommandSpec = {
  name: 'mcp-drive',
  summary: 'Drive this tool\'s own MCP server as a client: handshake, tools/list, single tool call, or batch calls.',
  description:
    'Spawns `node dist/cli.js mcp`, performs the MCP initialize handshake, lists the served tools, and optionally calls one tool (--tool NAME --args JSON) or replays a batch of calls from a JSON file (--batch). Every request is timeout-guarded; the child is killed when the drive finishes.',
  usage: 'ta mcp-drive [--tool <name> [--args <json>]] [--batch <file>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const cliJs = path.join(ctx.config.root, 'dist', 'cli.js');
    if (!(await exists(cliJs))) {
      ctx.log.error(`no ${path.relative(ctx.config.root, cliJs)} — build first (npm run build) so the MCP server exists to drive`);
      return 2;
    }
    const child = spawn(process.execPath, [cliJs, 'mcp'], { stdio: ['pipe', 'pipe', 'pipe'], cwd: ctx.config.root });
    if (child.stdin === null || child.stdout === null) {
      child.kill();
      ctx.log.error('mcp-drive: could not open pipes to the child server');
      return 1;
    }
    const client = new McpClient({ stdin: child.stdin, stdout: child.stdout, kill: (sig) => { child.kill(sig); } });
    const watchdog = setTimeout(() => { child.kill('SIGKILL'); }, GLOBAL_TIMEOUT_MS);
    try {
      const init = await client.initialize();
      const serverInfo = isPlainObject(init) && isPlainObject(init['serverInfo']) ? init['serverInfo'] : null;
      ctx.log.info(`mcp-drive: connected — server ${serverInfo !== null ? `${String(serverInfo['name'])} ${String(serverInfo['version'])}` : '(unknown)'}`);
      const tools = toolRows(await client.toolsList());
      ctx.log.table(tools.map((t) => ({ tool: t.name, description: (t.description ?? '').slice(0, 60) })));
      const toolFlag = typeof args.flags.tool === 'string' ? String(args.flags.tool) : null;
      const batchFlag = typeof args.flags.batch === 'string' ? String(args.flags.batch) : null;
      if (toolFlag !== null) {
        let toolArgs: Record<string, unknown> = {};
        const rawArgs = typeof args.flags['args'] === 'string' ? String(args.flags['args']) : typeof args.flags['arguments'] === 'string' ? String(args.flags['arguments']) : '';
        if (rawArgs !== '') {
          try {
            const parsed: unknown = JSON.parse(rawArgs);
            if (isPlainObject(parsed)) toolArgs = parsed;
          } catch {
            ctx.log.error(`mcp-drive: --args is not valid JSON: ${rawArgs}`);
            return 1;
          }
        }
        ctx.log.info(`mcp-drive: tools/call ${toolFlag} ${JSON.stringify(toolArgs)}\n${callText(await client.toolCall(toolFlag, toolArgs))}`);
      }
      if (batchFlag !== null) {
        const doc: unknown = JSON.parse(await fsp.readFile(path.resolve(ctx.config.root, batchFlag), 'utf8'));
        const calls = Array.isArray(doc) ? doc : [];
        for (const c of calls) {
          const name = isPlainObject(c) && typeof c['name'] === 'string' ? c['name'] : null;
          const cArgs = isPlainObject(c) && isPlainObject(c['arguments']) ? c['arguments'] : {};
          if (name === null) {
            ctx.log.warn(`mcp-drive: batch entry without a tool name — skipped`);
            continue;
          }
          ctx.log.info(`mcp-drive: batch tools/call ${name}:\n${callText(await client.toolCall(name, cArgs))}`);
        }
      }
      return 0;
    } catch (err) {
      ctx.log.error(`mcp-drive: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    } finally {
      clearTimeout(watchdog);
      client.close();
      child.stdin?.end();
    }
  },
};

const m: Module = {
  id: 'ai-mcp-driver',
  name: 'MCP Driver',
  category: 'ai',
  description:
    'Drives this tool\'s own MCP server as a client (ta mcp-drive): spawns the stdio server, performs the JSON-RPC 2.0 initialize handshake, lists the tools, calls a single tool, or replays a batch of calls.',
  keywords: ['mcp', 'client', 'json-rpc', 'spawn', 'drive', 'agent'],
  features: [
    { id: 'ai-mcp-driver:connect', name: 'Connect', description: 'Spawns `node dist/cli.js mcp` with piped stdio, sends initialize + notifications/initialized, and prints the serverInfo it got back (exit 2 with a build hint when dist is missing).', kind: 'adapter' },
    { id: 'ai-mcp-driver:tools-list', name: 'Tools list', description: 'tools/list is issued right after the handshake and rendered as a table of tool names and truncated descriptions.', kind: 'command' },
    { id: 'ai-mcp-driver:tool-call', name: 'Tool call', description: '--tool NAME (--arguments JSON) issues a timeout-guarded tools/call and prints the returned text content.', kind: 'command' },
    { id: 'ai-mcp-driver:batch-call', name: 'Batch call', description: '--batch <file.json> replays an array of {name, arguments} calls sequentially against the same connection; malformed entries are skipped with a warning.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(mcpDriveCommand);
    } catch (err) {
      ctx.log.warn(`ai-mcp-driver: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
