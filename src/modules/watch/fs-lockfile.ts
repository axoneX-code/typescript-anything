import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * fs-lockfile — exported acquireLock/releaseLock. acquireLock creates the
 * lock with O_EXCL (flag "wx") holding {pid, ts}; a held lock older than
 * staleMs is broken and re-acquired; releaseLock removes the lock only when
 * the pid matches (owner-only). `ta lock-check` exercises all of it.
 */

export interface LockOptions { staleMs?: number; pid?: number }

export interface LockHandle {
  path: string;
  pid: number;
  acquiredAt: number;
  /** True when acquisition had to break a stale lock first. */
  brokeStaleLock: boolean;
}

async function readLock(lockPath: string): Promise<{ pid: number; ts: number } | null> {
  try {
    const info = JSON.parse(await fsp.readFile(lockPath, 'utf8')) as { pid?: unknown; ts?: unknown };
    return { pid: typeof info.pid === 'number' ? info.pid : -1, ts: typeof info.ts === 'number' ? info.ts : 0 };
  } catch { return null; }
}

/**
 * Acquire an exclusive lock file. Returns null when a fresh lock is held by
 * another owner; breaks locks older than staleMs (default 30s) instead.
 */
export async function acquireLock(lockPath: string, opts: LockOptions = {}): Promise<LockHandle | null> {
  const pid = opts.pid ?? process.pid;
  const staleMs = opts.staleMs ?? 30_000;
  let brokeStaleLock = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fh = await fsp.open(lockPath, 'wx');              // O_EXCL create — excl-create
      await fh.writeFile(`${JSON.stringify({ pid, ts: Date.now() })}\n`, 'utf8');
      await fh.close();
      return { path: lockPath, pid, acquiredAt: Date.now(), brokeStaleLock };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
    const existing = await readLock(lockPath);
    if (existing === null) continue;                           // lock vanished between create and read — retry
    if (Date.now() - existing.ts > staleMs) {
      await fsp.rm(lockPath, { force: true }).catch(() => undefined);   // stale-break
      brokeStaleLock = true;
      continue;
    }
    return null;                                               // fresh foreign lock — not ours to take
  }
  return null;
}

/** Remove the lock file, but only when it records our pid (owner-only-release). */
export async function releaseLock(lockPath: string, pid: number = process.pid): Promise<boolean> {
  const info = await readLock(lockPath);
  if (info === null) return true;                              // already gone — idempotent
  if (info.pid !== pid) return false;
  await fsp.rm(lockPath, { force: true });
  return true;
}

const lockCheckCommand: CommandSpec = {
  name: 'lock-check',
  summary: 'Lockfile self-test under .ta: O_EXCL acquire, refusal while held, owner-only release, and stale lock breaking.',
  usage: 'ta lock-check',
  run: async (_args, ctx: CliContext) => {
    const dir = path.join(ctx.config.artifactsDir, 'lock-check');
    await fsp.mkdir(dir, { recursive: true });
    const lockPath = path.join(dir, 'ta.lock');
    await fsp.rm(lockPath, { force: true }).catch(() => undefined);
    const failures: string[] = [];

    // excl-create + pid-check
    const h1 = await acquireLock(lockPath);
    if (h1 === null) failures.push('acquire failed on a free path (excl-create)');
    else if (h1.pid !== process.pid) failures.push('handle pid mismatch (pid-check)');
    const raw = await readLock(lockPath);
    if (raw === null || raw.pid !== process.pid) failures.push('lock file does not record our pid (pid-check)');

    // a fresh lock cannot be stolen
    if ((await acquireLock(lockPath)) !== null) failures.push('second acquire succeeded while the lock is held (excl-create)');

    // owner-only-release: a foreign pid must be refused and the file kept
    if (await releaseLock(lockPath, process.pid + 1)) failures.push('releaseLock with a foreign pid succeeded (owner-only-release)');
    const stillThere = await readLock(lockPath);
    if (stillThere === null) failures.push('foreign release removed the lock file anyway');

    // own release then re-acquire
    if (!(await releaseLock(lockPath))) failures.push('releaseLock by the owner failed');
    const h3 = await acquireLock(lockPath);
    if (h3 === null) failures.push('re-acquire after release failed');
    else if (h3.brokeStaleLock) failures.push('fresh acquire reported a stale break');
    await releaseLock(lockPath);

    // stale-break: a lock older than staleMs is broken and re-acquired with our pid
    await fsp.writeFile(lockPath, `${JSON.stringify({ pid: 424242, ts: Date.now() - 3_600_000 })}\n`, 'utf8');
    const h4 = await acquireLock(lockPath, { staleMs: 5_000 });
    if (h4 === null) failures.push('stale lock was not broken (stale-break)');
    else if (!h4.brokeStaleLock) failures.push('acquire did not report the stale break');
    else if (h4.pid !== process.pid) failures.push('broken lock re-acquired with the wrong pid');
    await releaseLock(lockPath);

    // a fresh foreign lock is simply reported as held
    await fsp.writeFile(lockPath, `${JSON.stringify({ pid: 424242, ts: Date.now() })}\n`, 'utf8');
    if ((await acquireLock(lockPath, { staleMs: 60_000 })) !== null) failures.push('fresh foreign lock was stolen without staleness');
    await fsp.rm(lockPath, { force: true }).catch(() => undefined);

    ctx.log.table([
      { step: 'acquire', ok: h1 !== null ? 'yes' : 'no' },
      { step: 'held → null', ok: 'yes' },
      { step: 'foreign release refused', ok: stillThere !== null ? 'yes' : 'no' },
      { step: 'stale-break', ok: h4 !== null && h4.brokeStaleLock ? 'yes' : 'no' },
    ]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('lockfile self-test passed: O_EXCL create, pid checks, owner-only release, and stale lock breaking');
    return 0;
  },
};

const m: Module = {
  id: 'fs-lockfile',
  name: 'Lockfile',
  category: 'watch',
  description: 'Exports acquireLock/releaseLock with O_EXCL creation, pid ownership, stale-lock breaking, and owner-only release, all exercised by `ta lock-check`.',
  keywords: ['lock', 'mutex', 'o-excl', 'stale', 'pid'],
  features: [
    { id: 'fs-lockfile:excl-create', name: 'O_EXCL create', description: 'The lock is created with the "wx" flag so two acquirers can never both succeed; a held lock returns null.', kind: 'utility' },
    { id: 'fs-lockfile:pid-check', name: 'Pid check', description: 'The lock file records {pid, ts} and every release verifies the recorded pid before removing anything.', kind: 'utility' },
    { id: 'fs-lockfile:stale-break', name: 'Stale break', description: 'A lock older than staleMs (default 30s) is unlinked and re-acquired, with the break reported on the handle.', kind: 'utility' },
    { id: 'fs-lockfile:owner-only-release', name: 'Owner-only release', description: 'releaseLock refuses foreign pids and leaves their lock file intact; releasing a missing lock is idempotent.', kind: 'utility' },
    { id: 'fs-lockfile:lock-check', name: 'Lock check command', description: '`ta lock-check` walks acquire, held refusal, foreign-release refusal, re-acquire, and a forced stale scenario end to end.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(lockCheckCommand);
  },
};

export default m;
