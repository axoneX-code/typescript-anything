import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { ExtensionStore, Module, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';

/** Default wall-clock budget for one remote run (scp upload + ssh exec). */
const DEFAULT_TIMEOUT_MS = 60_000;
/** user@host or user@host:port — validated to keep remote commands injection-safe. */
const TARGET_RE = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+(?::[0-9]+)?$/;
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'StrictHostKeyChecking=accept-new'];

/** Resolved run target from TA_SSH_TARGET (user@host[:port]), or null when unset/invalid. */
function runTarget(): string | null {
  const t = process.env.TA_SSH_TARGET;
  return typeof t === 'string' && TARGET_RE.test(t) ? t : null;
}

/** POSIX single-quote wrapper for remote command pieces. */
function shQuote(v: string): string {
  return `'${v.replace(/'/g, `'\\''`)}'`;
}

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

/** ssh binary present when spawning it does not fail with ENOENT. */
function sshPresent(): boolean {
  try {
    const res = spawnSync('ssh', ['-V'], { timeout: 5000 });
    return (res.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT';
  } catch {
    return false;
  }
}

/** Store reference captured at registration for last-run collection. */
let store: ExtensionStore | null = null;

const sshAdapter: RuntimeAdapter = {
  id: 'remote-ssh',
  name: 'SSH Remote',
  description:
    'Remote host runner: syncs the target file with scp into a content-hash directory under /tmp/ta-remote on TA_SSH_TARGET (user@host[:port]), executes it with BatchMode ssh + node, and collects the remote result; no target configured yields an explicit exit-127 result.',

  /** Available when an ssh binary exists on this machine. */
  detect(): boolean {
    return sshPresent();
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    const started = performance.now();
    const target = runTarget();
    if (!target) {
      return {
        code: 127,
        stdout: '',
        stderr: 'remote-ssh: TA_SSH_TARGET unset or invalid — expected user@host[:port] (validated: ' + TARGET_RE.source + ')',
        timedOut: false,
        durationMs: Math.round((performance.now() - started) * 1000) / 1000,
      };
    }
    const abs = path.resolve(opts.cwd ?? process.cwd(), file);
    let bytes: Buffer;
    try {
      bytes = await fsp.readFile(abs);
    } catch (err) {
      return { code: 127, stdout: '', stderr: `remote-ssh: cannot read ${abs}: ${String(err)}`, timedOut: false, durationMs: performance.now() - started };
    }
    // sync: content-hash remote dir keeps concurrent runs from clobbering each other
    const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 12);
    const remoteDir = `/tmp/ta-remote/${digest}`;
    const remotePath = `${remoteDir}/${path.basename(abs)}`;
    const budgetMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const syncRes = await runChild('scp', [...SSH_OPTS, '--', abs, `${target}:${remoteDir}/`], { timeoutMs: Math.max(5000, Math.min(budgetMs, 30_000)) });
    if (syncRes.code !== 0) {
      return { ...syncRes, stderr: `remote-ssh: scp sync failed (${syncRes.code ?? 'signal'}): ${syncRes.stderr}` };
    }
    // exec: env prefix + node invocation, single-quoted piece by piece
    const envPrefix = Object.entries(opts.env ?? {}).map(([k, v]) => `env ${shQuote(`${k}=${v}`)}`).join(' ');
    const remoteCmd = [envPrefix, 'node', shQuote(remotePath), ...(opts.args ?? []).map(shQuote)].filter(Boolean).join(' ');
    const execRes = await runChild('ssh', [...SSH_OPTS, target, '--', remoteCmd], { timeoutMs: budgetMs });
    // collect: result + last-run record in the extension store
    if (store !== null) {
      try {
        store.set('runtime-remote-ssh:last-run', {
          target,
          file,
          remotePath,
          syncedBytes: bytes.byteLength,
          digest,
          code: execRes.code,
          timedOut: execRes.timedOut,
          syncMs: Math.round(syncRes.durationMs * 1000) / 1000,
          execMs: Math.round(execRes.durationMs * 1000) / 1000,
        });
      } catch { /* store unavailable — collection continues without the record */ }
    }
    if (execRes.timedOut) {
      return { ...execRes, stderr: execRes.stderr + `\nremote-ssh: run killed after ${budgetMs}ms on ${target} — raise RunOpts.timeoutMs for slow remote work` };
    }
    return execRes;
  },
};

const m: Module = {
  id: 'runtime-remote-ssh',
  name: 'SSH Remote',
  category: 'runtime',
  description: 'Registers the remote host runner descriptor: TA_SSH_TARGET resolution with strict validation, content-hash scp sync to /tmp/ta-remote, BatchMode ssh+node execution with remote env passing, and last-run collection into the extension store.',
  keywords: ['ssh', 'remote', 'scp', 'runner', 'exec', 'collect'],
  features: [
    { id: 'runtime-remote-ssh:target', name: 'Target resolution', description: 'TA_SSH_TARGET must match user@host[:port]; anything else yields an explicit exit-127 result naming the expected shape, keeping remote commands injection-safe.', kind: 'adapter' },
    { id: 'runtime-remote-ssh:sync-files', name: 'Content-hash sync', description: 'The target file is scp-uploaded into /tmp/ta-remote/<sha256-12>/ keyed by content hash, so concurrent runs with different file contents never clobber each other.', kind: 'adapter' },
    { id: 'runtime-remote-ssh:exec', name: 'BatchMode exec', description: 'Execution uses ssh with BatchMode=yes, ConnectTimeout, StrictHostKeyChecking=accept-new and runs `env K=V ... node <remotePath> args` with POSIX single-quoting for RunOpts.env and args.', kind: 'adapter' },
    { id: 'runtime-remote-ssh:collect', name: 'Result collection', description: 'Every run returns remote stdout/stderr/exit code plus durationMs, and a last-run record (target, remote path, digest, sync/exec timings) is stashed in the extension store.', kind: 'adapter' },
  ],
  register(ctx) {
    store = ctx.store;
    try {
      ctx.store.set('runtime-remote-ssh:target', runTarget() ?? 'unset');
    } catch {
      ctx.log.warn('remote-ssh: target stash skipped — store unavailable');
    }
    ctx.registerRuntime(sshAdapter);
  },
};

export default m;
