import path from 'node:path';
import type { Module, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';
import { spawnAsync } from '../../util.js';

/** `deno --version` probe budget — detection must never hang the CLI. */
const DETECT_TIMEOUT_MS = 3_000;
/** Default wall-clock budget for one deno run. */
const RUN_TIMEOUT_MS = 60_000;

/**
 * Least-privilege permission grants for `deno run`:
 *
 *   --allow-read   module loading + reading recorded evidence files
 *   --allow-env    parity with node runs that read process.env
 *
 * Every other capability (--allow-net, --allow-write, --allow-run,
 * --allow-ffi, --allow-hrtime) stays denied; the sandboxed script cannot
 * open sockets, mutate the filesystem, or shell out.
 */
const DENO_PERMISSION_FLAGS: readonly string[] = ['--allow-read', '--allow-env'];

interface DenoProbe {
  present: boolean;
  version: string | null;
}

/** Module-level probe cache — `deno --version` is spawned at most once per process. */
let probePromise: Promise<DenoProbe> | null = null;

function denoProbe(): Promise<DenoProbe> {
  probePromise ??= spawnAsync('deno', ['--version'], { timeoutMs: DETECT_TIMEOUT_MS }).then((res) => {
    // `deno --version` prints e.g. `deno 2.1.4 (release, x86_64-unknown-linux-gnu)`.
    const match = /\d+(?:\.\d+){1,2}(?:\+[0-9A-Za-z.-]+)?(?:-[0-9A-Za-z.-]+)?/.exec(res.stdout.trim());
    return { present: res.code === 0, version: match ? match[0] : null };
  });
  return probePromise;
}

/** A deno adapter that also exposes the detected version for reporters. */
export interface DenoAdapter extends RuntimeAdapter {
  /** Version string from the cached `deno --version` probe (null when absent/undecipherable). */
  version(): Promise<string | null>;
}

const SKIP_RESULT = (version: string | null): RunResult => ({
  code: null,
  stdout: '',
  stderr: `deno runtime not detected${version ? ` (last probed version: ${version})` : ''} — runFile skipped (absent-skip)`,
  timedOut: false,
  durationMs: 0,
});

const denoAdapter: DenoAdapter = {
  id: 'deno',
  name: 'Deno',
  description:
    'Runs JS/TS files with `deno run --allow-read --allow-env <file>` — detected once via a cached `deno --version` spawn (3s budget).',

  async detect(): Promise<boolean> {
    return (await denoProbe()).present;
  },

  async version(): Promise<string | null> {
    return (await denoProbe()).version;
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const cwd = opts.cwd ?? process.cwd();
    const target = path.resolve(cwd, file);
    const probe = await denoProbe();
    if (!probe.present) return SKIP_RESULT(probe.version);
    const env = opts.env ? ({ ...process.env, ...opts.env } as Record<string, string>) : undefined;
    const res = await spawnAsync(
      'deno',
      ['run', ...DENO_PERMISSION_FLAGS, target, ...(opts.args ?? [])],
      { cwd, env, timeoutMs: opts.timeoutMs ?? RUN_TIMEOUT_MS },
    );
    return {
      code: res.code,
      stdout: res.stdout,
      stderr: res.stderr,
      timedOut: res.timedOut,
      durationMs: res.durationMs,
    };
  },
};

const m: Module = {
  id: 'runtime-deno-adapter',
  name: 'Deno Runtime Adapter',
  category: 'runtime',
  description:
    'Registers the deno runtime adapter: caches a `deno --version` detection probe, runs files under a documented least-privilege permission set, and skips cleanly when deno is absent.',
  keywords: ['deno', 'runtime', 'adapter', 'permissions', 'sandbox', 'detect'],
  features: [
    {
      id: 'runtime-deno-adapter:deno-detect',
      name: 'Deno detection',
      description:
        'detect() spawns `deno --version` with a 3s timeout once, caching presence (and the parsed version) in a module-level probe.',
      kind: 'adapter',
    },
    {
      id: 'runtime-deno-adapter:deno-run',
      name: 'Deno run',
      description:
        'runFile spawns `deno run <flags> <file> [...args]` with merged env and a 60s default timeout kill (deno startup is slower than node/bun).',
      kind: 'adapter',
    },
    {
      id: 'runtime-deno-adapter:permission-flags',
      name: 'Permission flags',
      description:
        'Every run passes the documented default grant set --allow-read + --allow-env; net, write, run, ffi and hrtime stay denied by deno\'s sandbox.',
      kind: 'adapter',
    },
    {
      id: 'runtime-deno-adapter:absent-skip',
      name: 'Absent skip',
      description:
        'When no deno is on PATH, detect() returns false and runFile resolves a synthetic skipped RunResult (code null, explanatory stderr) instead of throwing.',
      kind: 'adapter',
    },
  ],
  register(ctx) {
    ctx.registerRuntime(denoAdapter);
  },
};

export default m;
