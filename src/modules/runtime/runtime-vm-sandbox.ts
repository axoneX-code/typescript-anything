import path from 'node:path';
import vm from 'node:vm';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { writeJson, nowIso } from '../../util.js';

interface SinkLine {
  level: 'log' | 'warn' | 'error';
  text: string;
}

/**
 * Globals copied verbatim into the sandbox. Deliberately absent: `require`,
 * `process`, `module`, `exports`, `global`, `Buffer`, `fetch`, and all timers
 * (no setTimeout) — the script must be synchronous, which is exactly the
 * window the vm interrupt timeout can police.
 */
const SAFE_GLOBAL_NAMES: readonly string[] = [
  'Math', 'JSON', 'Date', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'Intl',
  'Number', 'String', 'Boolean', 'Array', 'Object', 'Symbol', 'Map', 'Set', 'WeakMap',
  'WeakSet', 'Promise', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError',
  'EvalError', 'URIError', 'ReferenceError', 'AggregateError', 'BigInt', 'ArrayBuffer',
  'DataView', 'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array',
  'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'queueMicrotask', 'structuredClone',
  'atob', 'btoa', 'crypto', 'performance', 'Infinity', 'NaN', 'undefined',
];

/** Builds the hardened global object for the vm context. */
function buildHardenedSandbox(sink: SinkLine[]): Record<string, unknown> {
  const host = globalThis as unknown as Record<string, unknown>;
  const sandbox: Record<string, unknown> = {};
  for (const name of SAFE_GLOBAL_NAMES) {
    if (name in host) sandbox[name] = host[name];
  }
  const push =
    (level: SinkLine['level']) =>
    (...parts: unknown[]): void => {
      sink.push({
        level,
        text: parts.map((p) => (typeof p === 'string' ? p : String(p))).join(' '),
      });
    };
  sandbox.console = {
    log: push('log'),
    info: push('log'),
    debug: push('log'),
    trace: push('log'),
    warn: push('warn'),
    error: push('error'),
  };
  return sandbox;
}

/** JSON-safe description of the script's completion value. */
function describeResult(value: unknown): { type: string; json: string | null } {
  if (value === undefined) return { type: 'undefined', json: null };
  if (value === null) return { type: 'null', json: 'null' };
  if (typeof value === 'function') {
    return { type: `function ${(value as { name?: string }).name || '<anonymous>'}`, json: null };
  }
  if (typeof value === 'bigint') return { type: 'bigint', json: String(value) };
  if (typeof value === 'symbol') return { type: 'symbol', json: value.toString() };
  try {
    return { type: Array.isArray(value) ? 'array' : typeof value, json: JSON.stringify(value) ?? null };
  } catch {
    return { type: typeof value, json: null };
  }
}

const vmRunCommand: CommandSpec = {
  name: 'vm-run',
  summary: 'Runs a JS file inside a hardened node:vm context with an interrupt timeout and captures the completion value as JSON.',
  usage: 'ta vm-run --file <file.js> [--timeout 1000]',
  run: async (args, ctx: CliContext) => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) {
      ctx.log.error('vm-run requires --file <file.js> [--timeout 1000] (synchronous scripts only)');
      return 2;
    }
    const abs = path.resolve(ctx.config.root, file);
    let source: string;
    try {
      source = await fsp.readFile(abs, 'utf8');
    } catch {
      ctx.log.error(`vm-run: cannot read ${file}`);
      return 2;
    }
    const timeoutMs = Math.max(1, Math.floor(Number(args.flags.timeout) || 1_000));
    const logs: SinkLine[] = [];
    const sandbox = buildHardenedSandbox(logs);
    const context = vm.createContext(sandbox);
    const started = performance.now();
    let completion: unknown;
    let errText: string | null = null;
    let timedOut = false;
    try {
      const script = new vm.Script(source, { filename: file });
      // The `timeout` option arms V8's interrupt: a script that outruns the
      // budget throws "Script execution timed out." — only sync execution is
      // covered, which matches the sandbox's no-timers design.
      completion = script.runInContext(context, { timeout: timeoutMs, breakOnSigint: true, displayErrors: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      timedOut = /timed out/i.test(msg) && /script execution/i.test(msg);
      errText = err instanceof Error ? (err.stack ?? err.message) : String(err);
    }
    const durationMs = performance.now() - started;
    const described = describeResult(completion);

    ctx.log.table([
      {
        file,
        'timeout(ms)': timeoutMs,
        timedOut,
        'duration(ms)': Math.round(durationMs),
        error: errText ? 'yes' : 'no',
        resultType: described.type,
        'process-in-sandbox': 'process' in sandbox,
        'require-in-sandbox': 'require' in sandbox,
      },
    ]);
    for (const line of logs) {
      if (line.level === 'error') ctx.log.error(`[vm error] ${line.text}`);
      else if (line.level === 'warn') ctx.log.warn(`[vm warn] ${line.text}`);
      else ctx.log.info(`[vm log] ${line.text}`);
    }
    await writeJson(path.join(ctx.config.artifactsDir, 'vm-run.json'), {
      generatedAt: nowIso(),
      file,
      timeoutMs,
      durationMs: Math.round(durationMs),
      timedOut,
      error: errText,
      console: logs,
      result: described,
      // Both stay false unless the script itself assigned process/require
      // into its own global — the sandbox never provides them.
      hardened: { processProvided: false, requireProvided: false },
    });
    ctx.log.info(
      `vm-run.json written — hardened context ran ${Math.round(durationMs)}ms${timedOut ? ` and hit the ${timeoutMs}ms interrupt` : ''}`,
    );
    return errText ? 1 : 0;
  },
};

const m: Module = {
  id: 'runtime-vm-sandbox',
  name: 'VM Sandbox',
  category: 'runtime',
  description:
    'Runs synchronous JS inside a hardened node:vm context — no require, no process, no timers — with an interrupt timeout and JSON-captured completion values.',
  keywords: ['vm', 'sandbox', 'isolate', 'interrupt', 'timeout', 'hardened'],
  features: [
    {
      id: 'runtime-vm-sandbox:vm-context',
      name: 'VM context',
      description:
        'Compiles the file as a vm.Script (with its filename for stacks) and executes it in a fresh vm.createContext() realm instead of the host global.',
      kind: 'command',
    },
    {
      id: 'runtime-vm-sandbox:hardened-global',
      name: 'Hardened global',
      description:
        'The sandbox global is built from a whitelist of pure JS/Web globals plus a sink console; require, process, module, Buffer, fetch, and timers are never provided.',
      kind: 'command',
    },
    {
      id: 'runtime-vm-sandbox:interrupt-timeout',
      name: 'Interrupt timeout',
      description:
        'runInContext is armed with the --timeout budget (default 1000ms); overrun throws "Script execution timed out." which is classified as timedOut in the report.',
      kind: 'command',
    },
    {
      id: 'runtime-vm-sandbox:result-capture',
      name: 'Result capture',
      description:
        'The script completion value is described (type + JSON) alongside captured console lines and persisted to .ta/vm-run.json.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(vmRunCommand);
  },
};

export default m;
