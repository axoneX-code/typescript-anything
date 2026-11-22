import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-mutex-file — advisory file lock built on O_EXCL ("wx")
 * creation: the kernel guarantees exactly one creator, so the second
 * concurrent attempt fails fast with EEXIST. withRetry() retries the lock
 * with linear backoff and always runs the payload under it, unlocking in
 * a finally block (unlock-guarantee). `ta mutex-check` locks, proves a
 * second lock attempt fails fast, proves retries exhaust, then runs
 * real work under the mutex and verifies the lockfile is gone afterwards.
 */

/** Advisory mutex whose critical section is a lockfile on disk. */
export class FileMutex {
  private locked = false;
  private readonly lockPath: string;

  constructor(lockPath: string) {
    this.lockPath = lockPath;
  }

  get isLocked(): boolean {
    return this.locked;
  }

  /** excl-lock: O_EXCL create — exactly one process can win the open. */
  async lock(): Promise<boolean> {
    if (this.locked) return false; // self re-entrancy refused
    try {
      const fh = await fsp.open(this.lockPath, 'wx', 0o600);
      await fh.close();
      this.locked = true;
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') return false; // somebody else owns the lockfile
      throw err;
    }
  }

  /** unlock-guarantee: idempotent removal — unlocking twice is safe. */
  async unlock(): Promise<void> {
    this.locked = false;
    try {
      await fsp.rm(this.lockPath, { force: true });
    } catch {
      // the lockfile is already gone: unlock stays a no-op
    }
  }

  /** retry-backoff: retry the lock, then run fn under it, unlocking no matter how fn ends. */
  async withRetry<T>(fn: () => Promise<T>, attempts = 3, backoffMs = 50): Promise<T> {
    let held = false;
    for (let i = 0; i < attempts; i++) {
      held = await this.lock();
      if (held) break;
      if (i < attempts - 1) await new Promise<void>((r) => setTimeout(r, backoffMs * (i + 1)));
    }
    if (!held) {
      throw new Error(`FileMutex: could not acquire ${this.lockPath} after ${attempts} attempts`);
    }
    try {
      return await fn();
    } finally {
      await this.unlock();
    }
  }
}

const mutexCheckCommand: CommandSpec = {
  name: 'mutex-check',
  summary: 'Verify O_EXCL lockfile semantics: second lock fails fast, retries exhaust or acquire, unlock always removes the lockfile.',
  usage: 'ta mutex-check',
  description: 'Creates a FileMutex over .ta/mutex-check.lock, races two lockers, exercises retry exhaustion and a successful withRetry payload, and checks the lockfile lifecycle.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const lockPath = path.join(ctx.config.artifactsDir, 'mutex-check.lock');
    await fsp.mkdir(path.dirname(lockPath), { recursive: true });
    await fsp.rm(lockPath, { force: true }); // start from a clean slate
    const first = new FileMutex(lockPath);
    const second = new FileMutex(lockPath);
    const firstWon = await first.lock(); // excl-lock: the only creator
    const t0 = performance.now();
    const secondWon = await second.lock(); // fail-fast-second: EEXIST, no waiting
    const fastMs = performance.now() - t0;
    let exhausted = false;
    try {
      // retry-backoff on a lock that never frees within the attempt window
      await second.withRetry(async (): Promise<string> => 'never-runs', 2, 10);
    } catch {
      exhausted = true;
    }
    await first.unlock(); // unlock-guarantee part 1
    const payload = await second.withRetry(async (): Promise<string> => 'work-under-lock', 3, 20);
    const gone = await fsp.stat(lockPath).then(() => false, () => true); // unlock-guarantee part 2: removed after withRetry
    const ok = firstWon && !secondWon && fastMs < 500 && exhausted && payload === 'work-under-lock' && gone;
    ctx.log.table([
      {
        lockPath,
        firstLock: firstWon,
        secondLock: secondWon,
        secondFailFastMs: Math.round(fastMs),
        retryExhausted: exhausted,
        payload,
        lockfileRemovedAfter: gone,
        pass: ok,
      },
    ]);
    if (!ok) {
      ctx.log.error('mutex-check failed — O_EXCL semantics, retry backoff, or unlock guarantee violated');
      return 1;
    }
    ctx.log.info(`mutex-check passed — first lock won, second failed in ${Math.round(fastMs)}ms, retries exhausted then acquired, lockfile cleaned up`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-mutex-file',
  name: 'File Mutex',
  category: 'security',
  description: 'O_EXCL lockfile mutex with retry/backoff and guaranteed unlock, verified by mutex-check racing two lockers.',
  keywords: ['concurrency', 'mutex', 'lockfile', 'o-excl', 'backoff'],
  features: [
    { id: 'concurrency-mutex-file:excl-lock', name: 'Excl lock', description: 'lock() creates the lockfile with O_EXCL so the kernel admits exactly one locker; everyone else sees EEXIST.', kind: 'utility' },
    { id: 'concurrency-mutex-file:retry-backoff', name: 'Retry backoff', description: 'withRetry() retries the lock with linear backoff, then runs the payload under it, unlocking in a finally block.', kind: 'utility' },
    { id: 'concurrency-mutex-file:fail-fast-second', name: 'Fail fast second', description: 'A second concurrent lock attempt returns false immediately — mutex-check asserts it stays under 500ms.', kind: 'command' },
    { id: 'concurrency-mutex-file:unlock-guarantee', name: 'Unlock guarantee', description: 'unlock() is idempotent and removes the lockfile; mutex-check verifies the file is gone after the payload runs.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(mutexCheckCommand);
  },
};

export default m;
