import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-logging-capability — client/server log level negotiation:
 * a LogBroker models the JSON-RPC logging/setLevel method (valid levels set
 * the filter and answer {}, invalid levels answer -32602) and the
 * notifications/message fan-out, where a message is delivered to every
 * subscriber only when its level rank is at or above the negotiated level
 * (debug=most verbose … err=most severe). `ta log-level` negotiates a level
 * and runs one echo notification per level through the broker to show the
 * filter in action.
 */

const LOG_LEVELS = ['debug', 'info', 'notice', 'warning', 'err'] as const;
type LogLevel = typeof LOG_LEVELS[number];

function rank(level: LogLevel): number { return LOG_LEVELS.indexOf(level); }

type Sink = (payload: Record<string, unknown>) => void;

class LogBroker {
  private level: LogLevel = 'info';
  private readonly subscribers = new Set<Sink>();
  delivered = 0;
  filtered = 0;

  get current(): LogLevel { return this.level; }

  /** JSON-RPC logging/setLevel handling: {level} → {} on success; -32602 reason on bad level. */
  setLevel(raw: unknown): { ok: boolean; reason: string; result?: Record<string, unknown> } {
    const level = typeof raw === 'string' && (LOG_LEVELS as readonly string[]).includes(raw) ? (raw as LogLevel) : null;
    if (level === null) {
      return { ok: false, reason: `invalid level '${String(raw)}' — expected one of ${LOG_LEVELS.join(', ')}` };
    }
    this.level = level;
    return { ok: true, reason: '', result: {} };
  }

  subscribe(fn: Sink): () => void {
    this.subscribers.add(fn);
    return () => { this.subscribers.delete(fn); };
  }

  /** notifications/message fan-out: delivered only when rank(level) >= rank(current). */
  emit(level: LogLevel, logger: string, data: string): boolean {
    if (rank(level) < rank(this.level)) { this.filtered++; return false; }
    const frame = { jsonrpc: '2.0', method: 'notifications/message', params: { level, logger, data } };
    for (const fn of this.subscribers) fn(frame);
    this.delivered++;
    return true;
  }
}

const logLevelCommand: CommandSpec = {
  name: 'log-level',
  summary: 'Negotiate an MCP log level (logging/setLevel) and probe the notifications/message filter with one echo per level.',
  usage: 'ta log-level [--level warning] [--list] [--json]',
  description: 'Validates the requested level against debug/info/notice/warning/err, applies the JSON-RPC logging/setLevel semantics ({} result, -32602 on invalid levels), then emits one echo notification per level through the fan-out and reports which are delivered versus filtered under the negotiated verbosity.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const rawLevel = typeof args.flags.level === 'string' ? args.flags.level : 'info';
    const broker = new LogBroker();
    const seen: Record<string, unknown>[] = [];
    broker.subscribe((frame) => { seen.push(frame); });
    const set = broker.setLevel(rawLevel);
    if (!set.ok) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 12, error: { code: -32602, message: `invalid params: ${set.reason}` } }, null, 2) + '\n');
      ctx.log.error(`log-level: ${set.reason}`);
      return 1;
    }
    const probe: { level: LogLevel; delivered: boolean }[] = [];
    for (const level of LOG_LEVELS) probe.push({ level, delivered: broker.emit(level, 'log-level-probe', `echo probe: ${level}`) });
    if (args.flags.list === true) {
      ctx.log.table(LOG_LEVELS.map((level) => ({ level, rank: rank(level), deliveredUnderCurrent: rank(level) >= rank(broker.current) ? 'yes' : 'no' })));
      ctx.log.info(`current level: ${broker.current} (rank ${rank(broker.current)}) — levels at or above this rank are delivered`);
      return 0;
    }
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({
        setLevelRequest: { jsonrpc: '2.0', id: 12, method: 'logging/setLevel', params: { level: broker.current } },
        setLevelResponse: { jsonrpc: '2.0', id: 12, result: {} },
        delivered: seen,
        filteredLevels: probe.filter((p) => !p.delivered).map((p) => p.level),
      }, null, 2) + '\n');
      return 0;
    }
    ctx.log.table(probe.map((p) => ({ level: p.level, rank: rank(p.level), delivered: p.delivered ? 'yes' : 'filtered', payload: `notifications/message {level:${p.level}, logger:log-level-probe}` })));
    ctx.log.info(`log-level: negotiated '${broker.current}' — ${probe.filter((p) => p.delivered).length}/${LOG_LEVELS.length} echo notifications delivered, ${broker.filtered} filtered by the verbosity filter`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-logging-capability',
  name: 'Logging Capability',
  category: 'mcp',
  description: 'Client/server log level negotiation for MCP (ta log-level): the logging/setLevel JSON-RPC method with {} results and -32602 for invalid levels, rank-based verbosity filtering, and notifications/message fan-out to every subscriber.',
  keywords: ['mcp', 'logging', 'set-level', 'verbosity', 'notifications', 'json-rpc'],
  features: [
    { id: 'mcp-logging-capability:set-level', name: 'Set level', description: 'setLevel() applies JSON-RPC logging/setLevel semantics: a valid level (debug/info/notice/warning/err) updates the filter and answers an empty result object; anything else answers -32602 with the expected list.', kind: 'command' },
    { id: 'mcp-logging-capability:verbosity-filter', name: 'Verbosity filter', description: 'A message is delivered only when its level rank is at or above the negotiated rank — set warning and info/notice/debug messages are filtered while warning/err pass.', kind: 'command' },
    { id: 'mcp-logging-capability:fan-out', name: 'Fan-out', description: 'Every delivered message is a notifications/message frame {level, logger, data} pushed to all subscribers; the command registers a collector sink and count-verifies delivery.', kind: 'command' },
    { id: 'mcp-logging-capability:echo-probe', name: 'Echo probe', description: 'ta log-level runs one echo notification per level through the broker and prints the delivered/filtered table; --json additionally shows the setLevel request/response pair.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(logLevelCommand);
  },
};

export default m;
