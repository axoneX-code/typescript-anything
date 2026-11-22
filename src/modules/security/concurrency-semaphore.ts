import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-semaphore — counting semaphore with FIFO waiters.
 * acquire() is async and queues when no permit is free; release() hands the
 * permit directly to the head waiter (order-verify); tryAcquire() never
 * queues. `ta sema-check` fills both permits, asserts tryAcquire fails,
 * then releases slowly and verifies waiter acquisition order is exactly
 * FIFO with concurrency capped at the permit count.
 */

/** A counting semaphore whose waiters are granted strictly in FIFO order. */
export class Semaphore {
  private permits: number;
  private readonly waiters: Array<() => void> = [];

  constructor(permits: number) {
    this.permits = Math.max(1, Math.floor(permits) || 1);
  }

  get capacity(): number {
    return this.permits + this.waiters.length;
  }

  /** Available permits right now (does not count queued waiters). */
  get available(): number {
    return this.permits;
  }

  get queued(): number {
    return this.waiters.length;
  }

  /** async-acquire: returns immediately when a permit is free; otherwise parks FIFO. */
  async acquire(): Promise<void> {
    if (this.permits > 0 && this.waiters.length === 0) {
      this.permits--;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  /** try-acquire: takes a permit only when one is free AND nobody is queued (no barging). */
  tryAcquire(): boolean {
    if (this.permits > 0 && this.waiters.length === 0) {
      this.permits--;
      return true;
    }
    return false;
  }

  /** release(): transfers the permit straight to the head waiter (fifo-waiters) or returns it to the pool. */
  release(): void {
    const next = this.waiters.shift();
    if (next) {
      next();
      return;
    }
    this.permits++;
  }
}

const semaCheckCommand: CommandSpec = {
  name: 'sema-check',
  summary: 'Verify Semaphore FIFO ordering, tryAcquire behavior, and the concurrency ceiling.',
  usage: 'ta sema-check',
  description: 'Holds both permits of a 2-permit semaphore, queues five waiters, trickles permits back, and checks acquisition order and max concurrency.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const CAP = 2;
    const WAITERS = 5;
    const sema = new Semaphore(CAP);
    await sema.acquire();
    await sema.acquire();
    const fullTry = sema.tryAcquire(); // must be false: no permits, no barging past queued waiters
    const order: number[] = [];
    let concurrent = 0;
    let maxConcurrent = 0;
    const parked: Array<Promise<void>> = [];
    for (let i = 0; i < WAITERS; i++) {
      parked.push((async (): Promise<void> => {
        await sema.acquire();
        concurrent++;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        order.push(i);
        await new Promise<void>((r) => setTimeout(r, 8));
        concurrent--;
        sema.release();
      })());
    }
    setTimeout(() => sema.release(), 4); // hand back permit #1
    setTimeout(() => sema.release(), 20); // hand back permit #2
    await Promise.all(parked);
    const fifoOk = order.join(',') === '0,1,2,3,4'; // order-verify: strict FIFO
    const ok = !fullTry && fifoOk && maxConcurrent <= CAP && order.length === WAITERS && sema.available === CAP && sema.queued === 0;
    ctx.log.table([
      {
        permits: CAP,
        waiters: WAITERS,
        tryAcquireWhileFull: fullTry,
        acquisitionOrder: order.join(','),
        maxConcurrent,
        availableAtRest: sema.available,
        pass: ok,
      },
    ]);
    if (!ok) {
      ctx.log.error(`sema-check failed — tryAcquire while full returned ${String(fullTry)}, order ${order.join(',')}, max concurrent ${maxConcurrent}`);
      return 1;
    }
    ctx.log.info(`sema-check passed — waiters granted in strict FIFO order, max concurrent ${maxConcurrent} ≤ ${CAP}, both permits returned`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-semaphore',
  name: 'Semaphore',
  category: 'security',
  description: 'Counting semaphore with async acquire, FIFO waiters, non-barging tryAcquire, and a sema-check command verifying order and the concurrency ceiling.',
  keywords: ['concurrency', 'semaphore', 'fifo', 'async', 'permits'],
  features: [
    { id: 'concurrency-semaphore:async-acquire', name: 'Async acquire', description: 'acquire() parks queued callers as promises when no permit is free and resumes them on release.', kind: 'utility' },
    { id: 'concurrency-semaphore:fifo-waiters', name: 'FIFO waiters', description: 'release() grants the head waiter directly, so acquisition order equals queue order.', kind: 'utility' },
    { id: 'concurrency-semaphore:try-acquire', name: 'Try acquire', description: 'tryAcquire() succeeds only when a permit is free and no one is queued — it never barges ahead of waiters.', kind: 'utility' },
    { id: 'concurrency-semaphore:order-verify', name: 'Order verify', description: 'sema-check asserts the recorded acquisition order is exactly FIFO and concurrency never exceeds the permits.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(semaCheckCommand);
  },
};

export default m;
