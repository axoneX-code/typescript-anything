import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { Module, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';

/** Default wall-clock budget for one electron run when the caller passes no timeout. */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Spawn helper: collects stdout/stderr, SIGKILLs on timeout, never rejects. */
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

const electronAdapter: RuntimeAdapter = {
  id: 'electron',
  name: 'Electron',
  description:
    'Runs a JS file under Electron: node-compatible mode by default (ELECTRON_RUN_AS_NODE=1, no GUI, same V8 evidence class) or as a real main process with --no-sandbox --enable-logging when RunOpts.env.ELECTRON_MAIN=1.',

  /** Electron is available when a local install, an override path, or a PATH binary exists. */
  detect(): boolean {
    try {
      const override = process.env.ELECTRON_OVERRIDE_EXEC_PATH;
      if (typeof override === 'string' && override) return true;
      if (existsSync(path.join(process.cwd(), 'node_modules', 'electron', 'cli.js'))) return true;
      return binaryPresent('electron', ['--version']);
    } catch {
      return false;
    }
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const cwd = opts.cwd ?? process.cwd();
    const target = path.resolve(cwd, file);
    // launcher resolution: local electron install first, override path second, PATH binary last
    let cmd = 'electron';
    const pre: string[] = [];
    const localCli = path.join(cwd, 'node_modules', 'electron', 'cli.js');
    const override = process.env.ELECTRON_OVERRIDE_EXEC_PATH;
    if (existsSync(localCli)) {
      cmd = process.execPath;
      pre.push(localCli);
    } else if (typeof override === 'string' && override) {
      cmd = override;
    }
    // main mode runs the file as the electron main process; node-compatible mode sets ELECTRON_RUN_AS_NODE
    const mainMode = opts.env?.ELECTRON_MAIN === '1';
    const flags = mainMode ? ['--no-sandbox', '--enable-logging'] : [];
    const env: Record<string, string> = { ...(opts.env ?? {}) };
    if (!mainMode) env.ELECTRON_RUN_AS_NODE = '1';
    const merged = { ...process.env, ...env } as Record<string, string>;
    const args = [...pre, ...flags, target, ...(opts.args ?? [])];
    const res = await runChild(cmd, args, { cwd, env: merged, timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    if (res.timedOut) {
      return { ...res, stderr: res.stderr + '\nelectron run killed after timeout — a main-process script must quit (app.quit) or the run exceeds the wall clock' };
    }
    return res;
  },
};

const m: Module = {
  id: 'runtime-electron',
  name: 'Electron',
  category: 'runtime',
  description: 'Registers the Electron main-process runner: local-install/override/PATH launcher detection, node-compatible runs via ELECTRON_RUN_AS_NODE, real main-process runs with --no-sandbox --enable-logging, and a hard timeout kill.',
  keywords: ['electron', 'runtime', 'main-process', 'run-as-node', 'sandbox', 'timeout'],
  features: [
    { id: 'runtime-electron:detect', name: 'Launcher detect', description: 'Detects Electron through three real probes: node_modules/electron/cli.js on disk, the ELECTRON_OVERRIDE_EXEC_PATH env var, and an electron binary on PATH (ENOENT-checked).', kind: 'adapter' },
    { id: 'runtime-electron:run-main', name: 'Main-process run', description: 'Setting RunOpts.env.ELECTRON_MAIN=1 runs the file as the electron main process (GUI-capable, chromium runtime); the default mode runs it node-compatible via ELECTRON_RUN_AS_NODE=1 with no GUI.', kind: 'adapter' },
    { id: 'runtime-electron:flags', name: 'Run flags', description: 'Main-process runs carry --no-sandbox (headless CI containers) and --enable-logging (console routed to stderr); node-compatible runs carry none and accept node CLI semantics.', kind: 'adapter' },
    { id: 'runtime-electron:timeout', name: 'Timeout kill', description: 'Runs default to a 30s wall clock; expiry SIGKILLs the electron process, reports timedOut with code null, and appends a note that main scripts must call app.quit.', kind: 'adapter' },
  ],
  register(ctx) {
    ctx.registerRuntime(electronAdapter);
  },
};

export default m;
