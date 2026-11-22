import path from 'node:path';
import type { Module, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';
import { spawnAsync } from '../../util.js';

/** Default wall-clock budget for one node run when the caller passes no timeout. */
const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * The baseline runtime adapter: runs a plain JS/ESM file with the exact
 * interpreter that is executing the CLI (`process.execPath`), so evidence
 * recorded in this process is replayed under the same V8 build.
 */
const nodeAdapter: RuntimeAdapter = {
  id: 'node',
  name: 'Node.js',
  description:
    'Runs a JS/ESM file with the current interpreter (process.execPath) — the baseline every other runtime adapter is compared against.',

  /** Cheap existence check: the interpreter running this process is, by definition, present. */
  detect(): boolean {
    return typeof process.execPath === 'string' && process.execPath.length > 0;
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const cwd = opts.cwd ?? process.cwd();
    const target = path.resolve(cwd, file);
    // Explicit environment merge: caller vars win over the ambient ones.
    // (spawnAsync re-merges over process.env, which is idempotent here.)
    const env = opts.env ? ({ ...process.env, ...opts.env } as Record<string, string>) : undefined;
    const res = await spawnAsync(process.execPath, [target, ...(opts.args ?? [])], {
      cwd,
      env,
      // Timeout defaults to a hard 30s wall clock; on expiry spawnAsync
      // SIGKILLs the child and reports timedOut: true.
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    });
    return {
      code: res.code,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: res.timedOut,
      // durationMs measured with performance.now() inside spawnAsync.
      durationMs: res.durationMs,
    };
  },
};

const m: Module = {
  id: 'runtime-node-spawn',
  name: 'Node Runtime Spawn',
  category: 'runtime',
  description:
    'Registers the baseline node runtime adapter: spawns process.execPath with the target file, merged env vars, a hard timeout kill, and performance.now()-based duration capture.',
  keywords: ['node', 'spawn', 'runtime', 'adapter', 'timeout', 'env'],
  features: [
    {
      id: 'runtime-node-spawn:node-spawn',
      name: 'Node spawn',
      description:
        'runFile resolves the target against the run cwd and spawns process.execPath with [file, ...args].',
      kind: 'adapter',
    },
    {
      id: 'runtime-node-spawn:env-merge',
      name: 'Environment merge',
      description:
        'RunOpts.env is merged over process.env before the spawn, so injected vars (TA_* knobs, NODE_OPTIONS) reach the child while ambient ones survive.',
      kind: 'adapter',
    },
    {
      id: 'runtime-node-spawn:timeout-kill',
      name: 'Timeout kill',
      description:
        'A missing timeoutMs defaults to 30s; on expiry the child is SIGKILLed and RunResult.timedOut is true with code null.',
      kind: 'adapter',
    },
    {
      id: 'runtime-node-spawn:duration-capture',
      name: 'Duration capture',
      description:
        'Every run reports durationMs taken from performance.now() around the child lifetime, feeding matrix/parity timing reports.',
      kind: 'adapter',
    },
  ],
  register(ctx) {
    ctx.registerRuntime(nodeAdapter);
  },
};

export default m;
