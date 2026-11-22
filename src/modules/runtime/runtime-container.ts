import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Module, ModuleContext, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';

/** Image used for real container runs — only when already present locally (never pulled). */
const IMAGE = 'node:20-alpine';
const CONTAINER_MEMORY = '512m';
const LOCAL_HEAP_MB = 256;
const DEFAULT_TIMEOUT_MS = 20_000;

async function runChild(cmd: string, args: string[], o: { cwd?: string; env?: Record<string, string>; timeoutMs: number }): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    const started = performance.now();
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let child: ChildProcess;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = (): number => Math.round((performance.now() - started) * 1000) / 1000;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, durationMs: elapsed() });
    };
    try {
      child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: 127, stdout: '', stderr: `spawn failed: ${String(err)}`, timedOut: false, durationMs: elapsed() });
      return;
    }
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* child already gone */ }
    }, o.timeoutMs);
    child.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr + String(err), timedOut: false, durationMs: elapsed() });
    });
    child.on('close', (code: number | null) => finish(code));
  });
}

/** A command is present when spawning it does not fail with ENOENT. */
function binaryPresent(cmd: string, probeArgs: string[]): boolean {
  try {
    const res = spawnSync(cmd, probeArgs, { timeout: 5000 });
    return (res.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT';
  } catch {
    return false;
  }
}

/** True when already inside a container: /.dockerenv or a container-marker cgroup. */
function inContainer(): boolean {
  try {
    if (existsSync('/.dockerenv')) return true;
    const cgroup = readFileSync('/proc/self/cgroup', 'utf8');
    return /docker|containerd|kubepods|lxc|podman/.test(cgroup);
  } catch {
    return false;
  }
}

/** The image is usable without any network pull only when it exists locally. */
function imageLocal(engine: string): boolean {
  try {
    const res = spawnSync(engine, ['image', 'inspect', IMAGE], { timeout: 10_000 });
    return res.status === 0;
  } catch {
    return false;
  }
}

function engineOf(): 'docker' | 'podman' | null {
  if (binaryPresent('docker', ['--version'])) return 'docker';
  if (binaryPresent('podman', ['--version'])) return 'podman';
  return null;
}

const containerAdapter: RuntimeAdapter = {
  id: 'container',
  name: 'Container',
  description:
    'Container-style isolation runner: runs the file under docker/podman with --cpus/--memory limits when a local node image exists, otherwise emulates the isolation locally with a scrubbed env and a 256MB heap cap; kills hard on timeout.',

  /** Available when a container engine exists or the current host already is a container. */
  detect(): boolean {
    try {
      return engineOf() !== null || inContainer();
    } catch {
      return false;
    }
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const cwd = opts.cwd ?? process.cwd();
    const target = path.resolve(cwd, file);
    const cores = cpus().length || 1;
    // cpus: leave one core for the supervisor — the same budget the real container run gets
    const cpuLimit = Math.max(1, cores - 1);
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const engine = engineOf();
    const rel = path.relative(cwd, target);
    const mountable = !rel.startsWith('..') && !path.isAbsolute(rel);
    if (engine && imageLocal(engine) && mountable) {
      const args = [
        'run', '--rm',
        '--cpus', String(cpuLimit),
        '--memory', CONTAINER_MEMORY,
        '-v', `${cwd}:/work`,
        '-w', '/work',
        ...Object.entries(opts.env ?? {}).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        IMAGE,
        'node',
        `/${rel.replace(/\\/g, '/')}`,
        ...(opts.args ?? []),
      ];
      return runChild(engine, args, { cwd, env: { ...process.env, ...opts.env } as Record<string, string>, timeoutMs });
    }
    // local isolation: minimal env allowlist + heap cap — no ambient variable leakage
    const scrubbed: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      TMPDIR: process.env.TMPDIR ?? '/tmp',
      ...(opts.env ?? {}),
    };
    const res = await runChild(
      process.execPath,
      [`--max-old-space-size=${LOCAL_HEAP_MB}`, target, ...(opts.args ?? [])],
      { cwd, env: scrubbed, timeoutMs },
    );
    const note = `container isolation emulated locally (engine=${engine ?? 'none'}): env scrubbed to PATH/HOME/TMPDIR, heap capped at ${LOCAL_HEAP_MB}MB, cpu budget ${cpuLimit}/${cores} core(s)`;
    return { ...res, stderr: res.stderr ? `${res.stderr}\n${note}` : note };
  },
};

const m: Module = {
  id: 'runtime-container',
  name: 'Container',
  category: 'runtime',
  description: 'Registers the container-style isolation runner descriptor: docker/podman detection, real --cpus/--memory-limited runs against a local node image, local env-scrubbed heap-capped emulation fallback, and a hard timeout kill.',
  keywords: ['container', 'docker', 'podman', 'isolation', 'cpus', 'timeout'],
  features: [
    { id: 'runtime-container:detect', name: 'Engine detect', description: 'Detects docker or podman via version probes and recognizes an already-containerized host via /.dockerenv or /proc/self/cgroup markers (docker/containerd/kubepods/lxc/podman).', kind: 'adapter' },
    { id: 'runtime-container:isolation', name: 'Isolation modes', description: 'With a local node:20-alpine image it runs docker/podman --rm with cpu/memory limits; otherwise it emulates isolation: env scrubbed to a PATH/HOME/TMPDIR allowlist plus a 256MB heap cap, noted on stderr.', kind: 'adapter' },
    { id: 'runtime-container:cpus', name: 'CPU budget', description: 'Core count from node:os drives the --cpus limit (cores minus one for the supervisor) in container mode and is reported in the emulated-isolation note; the descriptor is stashed at registration.', kind: 'utility' },
    { id: 'runtime-container:timeout', name: 'Timeout kill', description: 'Runs default to a 20s wall clock; expiry SIGKILLs the container/emulated child and reports timedOut with code null and the measured durationMs.', kind: 'adapter' },
  ],
  register(ctx) {
    ctx.registerRuntime(containerAdapter);
    try {
      ctx.store.set('runtime-container:descriptor', {
        image: IMAGE,
        memory: CONTAINER_MEMORY,
        localHeapMb: LOCAL_HEAP_MB,
        cpus: cpus().length || 1,
        engine: engineOf(),
        inContainer: inContainer(),
        defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
      });
    } catch {
      ctx.log.warn('runtime-container: descriptor stash skipped — store unavailable');
    }
  },
};

export default m;
