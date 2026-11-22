import path from 'node:path';
import type { Module, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';
import { spawnAsync } from '../../util.js';

/** `bun --version` probe budget — detection must never hang the CLI. */
const DETECT_TIMEOUT_MS = 3_000;
/** Default wall-clock budget for one bun run. */
const RUN_TIMEOUT_MS = 30_000;

interface BunProbe {
  present: boolean;
  version: string | null;
}

/**
 * Module-level probe cache. detect() must be cheap after the first call, so
 * the `bun --version` spawn happens at most once per process and both the
 * presence bit and the parsed version string are memoized.
 */
let probePromise: Promise<BunProbe> | null = null;

function bunProbe(): Promise<BunProbe> {
  probePromise ??= spawnAsync('bun', ['--version'], { timeoutMs: DETECT_TIMEOUT_MS }).then((res) => {
    // Accept `1.1.21`, `1.1.25-canary.46`, `0.8.x` — at least major.minor.
    const match = /\d+(?:\.\d+){1,2}(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?/.exec(res.stdout.trim());
    return { present: res.code === 0, version: match ? match[0] : null };
  });
  return probePromise;
}

/** A bun adapter that also exposes the detected version for reporters. */
export interface BunAdapter extends RuntimeAdapter {
  /** Version string from the cached `bun --version` probe (null when absent/undecipherable). */
  version(): Promise<string | null>;
}

const SKIP_RESULT = (version: string | null): RunResult => ({
  code: null,
  stdout: '',
  stderr: `bun runtime not detected${version ? ` (last probed version: ${version})` : ''} — runFile skipped (absent-skip)`,
  timedOut: false,
  durationMs: 0,
});

const bunAdapter: BunAdapter = {
  id: 'bun',
  name: 'Bun',
  description:
    'Runs JS/TS files with the Bun runtime when present — detected once via a cached `bun --version` spawn (3s budget).',

  async detect(): Promise<boolean> {
    return (await bunProbe()).present;
  },

  async version(): Promise<string | null> {
    return (await bunProbe()).version;
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const cwd = opts.cwd ?? process.cwd();
    const target = path.resolve(cwd, file);
    // Probe lazily so runFile works even when detect() was never called
    // (the promise is cached, so repeated calls never re-spawn).
    const probe = await bunProbe();
    if (!probe.present) return SKIP_RESULT(probe.version);
    const env = opts.env ? ({ ...process.env, ...opts.env } as Record<string, string>) : undefined;
    const res = await spawnAsync('bun', [target, ...(opts.args ?? [])], {
      cwd,
      env,
      timeoutMs: opts.timeoutMs ?? RUN_TIMEOUT_MS,
    });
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
  id: 'runtime-bun-adapter',
  name: 'Bun Runtime Adapter',
  category: 'runtime',
  description:
    'Registers the bun runtime adapter: caches a `bun --version` detection probe, runs files with `bun <file>`, reports the detected version, and skips cleanly when bun is absent.',
  keywords: ['bun', 'runtime', 'adapter', 'detect', 'version', 'skip'],
  features: [
    {
      id: 'runtime-bun-adapter:bun-detect',
      name: 'Bun detection',
      description:
        'detect() spawns `bun --version` with a 3s timeout once, caching presence in a module-level probe so later calls are free.',
      kind: 'adapter',
    },
    {
      id: 'runtime-bun-adapter:bun-run',
      name: 'Bun run',
      description: 'runFile spawns `bun <file> [...args]` with merged env, resolved target, and a 30s default timeout kill.',
      kind: 'adapter',
    },
    {
      id: 'runtime-bun-adapter:version-report',
      name: 'Version report',
      description:
        'The detected bun version string is parsed from the probe output and exposed through the adapter\'s version() accessor.',
      kind: 'adapter',
    },
    {
      id: 'runtime-bun-adapter:absent-skip',
      name: 'Absent skip',
      description:
        'When the probe finds no bun, detect() returns false and runFile returns a synthetic skipped RunResult (code null, explanatory stderr) instead of throwing.',
      kind: 'adapter',
    },
  ],
  register(ctx) {
    ctx.registerRuntime(bunAdapter);
  },
};

export default m;
