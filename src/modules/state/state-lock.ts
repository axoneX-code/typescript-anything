import { promises as fsp } from 'node:fs';
import { hostname } from 'node:os';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * state-lock — cross-process lockfile (.ta/state.lock) stamped with the owner
 * pid, hostname and heartbeat ts. A gate check exercises the full contract in
 * a sandbox lock: O_EXCL acquire, timeout-wait refusal, stale detection (age
 * or dead pid), force-break of a fresh foreign lock, and owner-checked
 * release — then reports the health of the real lock without touching it.
 */

interface LockStamp { pid: number; ts: number; host: string }
interface AcqOpts { staleMs?: number; timeoutMs?: number; force?: boolean }
interface AcqResult { pid: number; brokeStale: boolean; brokeForce: boolean; waitedMs: number }

function lockPath(gctx: GateContext): string {
  return path.join(gctx.config.artifactsDir, 'state.lock');
}

async function readStamp(file: string): Promise<LockStamp | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
    return {
      pid: typeof raw['pid'] === 'number' ? raw['pid'] : -1,
      ts: typeof raw['ts'] === 'number' ? raw['ts'] : 0,
      host: typeof raw['host'] === 'string' ? raw['host'] : '',
    };
  } catch {
    return null;
  }
}

/** pid liveness probe: signal 0 detects whether the stamped owner still exists. */
function pidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Acquire via O_EXCL; wait until timeoutMs; break stale (age > staleMs or dead pid) or any lock when force. */
async function acquire(file: string, opts: AcqOpts = {}): Promise<AcqResult | null> {
  const staleMs = opts.staleMs ?? 30_000;
  const deadline = Date.now() + (opts.timeoutMs ?? 0);
  const startedAt = Date.now();
  let brokeStale = false;
  let brokeForce = false;
  for (;;) {
    try {
      const fh = await fsp.open(file, 'wx');
      await fh.writeFile(`${JSON.stringify({ pid: process.pid, ts: Date.now(), host: hostname() })}\n`, 'utf8');
      await fh.close();
      return { pid: process.pid, brokeStale, brokeForce, waitedMs: Date.now() - startedAt };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const cur = await readStamp(file);
    if (cur === null) continue;
    const stale = Date.now() - cur.ts > staleMs || !pidAlive(cur.pid);
    if (stale || opts.force === true) {
      await fsp.rm(file, { force: true }).catch(() => undefined);
      if (stale) brokeStale = true;
      else brokeForce = true;
      continue;
    }
    if ((opts.timeoutMs ?? 0) === 0 || Date.now() >= deadline) return null;
    await new Promise<void>((r) => setTimeout(r, 25));
  }
}

/** Release the lock only when it records our pid (owner-checked). */
async function release(file: string, pid: number = process.pid): Promise<boolean> {
  const cur = await readStamp(file);
  if (cur === null) return true;
  if (cur.pid !== pid) return false;
  await fsp.rm(file, { force: true });
  return true;
}

const lockCheck: GateCheck = {
  id: 'state-lock:cross-process',
  name: 'Cross-process state lock',
  severity: 'warn',
  description: 'Exercises pid-stamped lockfile acquire / timeout-wait / stale detection / force-break / release in a sandbox, then reports the health of the real .ta/state.lock.',
  async run(gctx: GateContext): Promise<CheckResult> {
    const id = 'state-lock:cross-process';
    try {
      const sandbox = `${lockPath(gctx)}.check`;
      await fsp.mkdir(path.dirname(sandbox), { recursive: true });
      await fsp.rm(sandbox, { force: true }).catch(() => undefined);
      const failures: string[] = [];

      const h1 = await acquire(sandbox);
      if (h1 === null) failures.push('acquire failed on a free path');
      const stamp = await readStamp(sandbox);
      if (stamp === null || stamp.pid !== process.pid) failures.push('lock file does not stamp our pid');
      if (stamp !== null && stamp.host !== hostname()) failures.push('lock file does not stamp the hostname');

      const t0 = Date.now();
      const held = await acquire(sandbox, { timeoutMs: 120 });
      const waited = Date.now() - t0;
      if (held !== null) failures.push('a fresh lock was stolen without force');
      if (waited < 100) failures.push(`acquire gave up after ${waited}ms — timeout-wait not honored`);

      const DEAD = 4194304;
      await fsp.writeFile(sandbox, `${JSON.stringify({ pid: DEAD, ts: Date.now() - 3_600_000, host: hostname() })}\n`, 'utf8');
      const h2 = await acquire(sandbox, { staleMs: 60_000 });
      if (h2 === null || !h2.brokeStale) failures.push('stale lock (age) was not broken');
      if (pidAlive(DEAD)) failures.push('dead pid was reported alive');

      await fsp.writeFile(sandbox, `${JSON.stringify({ pid: DEAD, ts: Date.now(), host: hostname() })}\n`, 'utf8');
      const h3 = await acquire(sandbox, { staleMs: 60_000 });
      if (h3 === null || !h3.brokeStale) failures.push('stale lock (dead pid, fresh ts) was not broken');

      await fsp.writeFile(sandbox, `${JSON.stringify({ pid: process.pid, ts: Date.now(), host: hostname() })}\n`, 'utf8');
      const h4 = await acquire(sandbox, { staleMs: 60_000, force: true });
      if (h4 === null || !h4.brokeForce) failures.push('force did not break a fresh live-owner lock');

      if (!(await release(sandbox))) failures.push('owner release failed');
      await fsp.rm(sandbox, { force: true }).catch(() => undefined);

      const details: string[] = [
        'sandbox: O_EXCL acquire + pid/host stamp verified',
        `sandbox: fresh-lock acquisition waited ${waited}ms then refused (timeout-wait)`,
        'sandbox: stale locks broken by age and by dead pid',
        'sandbox: force broke a fresh live-owner lock; owner-checked release passed',
      ];
      const real = await readStamp(lockPath(gctx));
      if (real !== null) {
        const age = Date.now() - real.ts;
        details.push(`real lock: held by pid ${real.pid} on ${real.host || '?'} for ${age}ms (pid alive: ${pidAlive(real.pid)})`);
      } else {
        details.push('real lock: not held');
      }
      if (failures.length > 0) {
        return { check: id, status: 'fail', severity: 'warn', summary: `state lock self-test failed (${failures.length} step(s))`, details: [...failures, ...details] };
      }
      return { check: id, status: 'pass', severity: 'warn', summary: 'state lock self-test passed: pid stamp, timeout-wait, stale detection, force, owner-only release', details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'state-lock',
  name: 'State Lock',
  category: 'state',
  description: 'Cross-process .ta/state.lock with pid+host stamping, stale detection by age or dead pid, force-break, and timeout-waited acquisition, all exercised by a gate check.',
  keywords: ['lock', 'mutex', 'pid', 'stale', 'cross-process'],
  features: [
    { id: 'state-lock:pid-stamp', name: 'Pid stamp', description: 'The lock is created with O_EXCL and records {pid, host, ts} so any process can identify the owner; release is refused for foreign pids.', kind: 'utility' },
    { id: 'state-lock:stale-detect', name: 'Stale detect', description: 'A lock older than staleMs (default 30s) OR stamped with a pid that no longer exists (signal-0 probe) is unlinked and re-acquired.', kind: 'detector' },
    { id: 'state-lock:force-break', name: 'Force break', description: 'acquire({force:true}) breaks even a fresh, live-owner lock when the caller explicitly opts in, reported as brokeForce on the handle.', kind: 'utility' },
    { id: 'state-lock:timeout-wait', name: 'Timeout wait', description: 'Acquisition against a held lock retries every 25ms until timeoutMs expires, then returns null — the waited time is measured by the gate check.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(lockCheck);
  },
};

export default m;
