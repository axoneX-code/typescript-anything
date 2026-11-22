import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-worker-pool — pure-logic task pool (no worker_threads).
 * submit() queues a task-returning promise factory, at most N run
 * concurrently, drain() waits for queue and in-flight work to reach zero.
 * `ta pool-check` pushes real async tasks through a size-3 pool and
 * verifies max in-flight never exceeds the limit.
 */

/** A bounded-concurrency task queue. Tasks are promise factories — no threads involved. */
export class WorkerPool {
  private readonly limit: number;
  private readonly queue: Array<() => void> = [];
  private active = 0;

  constructor(concurrency: number) {
    this.limit = Math.max(1, Math.floor(concurrency) || 1);
  }

  get concurrency(): number {
    return this.limit;
  }

  /** inflight-count: tasks currently executing. */
  get inflight(): number {
    return this.active;
  }

  get queued(): number {
    return this.queue.length;
  }

  /** queue-submit: returns the task's promise; starts it immediately if a slot is free, else queues FIFO. */
  submit<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = (): void => {
        this.active++;
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          this.active--;
          this.pump();
        };
        try {
          Promise.resolve(task()).then(
            (value) => { finish(); resolve(value); },
            (err) => { finish(); reject(err); },
          );
        } catch (err) {
          finish();
          reject(err);
        }
      };
      if (this.active < this.limit) start();
      else this.queue.push(start);
    });
  }

  private pump(): void {
    const next = this.queue.shift();
    if (next) next();
  }

  /** drain-verify: resolves only when nothing is queued or in flight. */
  async drain(): Promise<void> {
    while (this.active > 0 || this.queue.length > 0) {
      await new Promise<void>((r) => setTimeout(r, 2));
    }
  }
}

const poolCheckCommand: CommandSpec = {
  name: 'pool-check',
  summary: 'Run async tasks through a size-3 WorkerPool and verify max in-flight never exceeds the limit.',
  usage: 'ta pool-check',
  description: 'Submits 24 staggered async tasks to a concurrency-3 pool, samples the in-flight count, drains, and reports the observed maximum.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const LIMIT = 3;
    const TASKS = 24;
    const pool = new WorkerPool(LIMIT);
    let maxInflight = 0;
    const jobs: Array<Promise<number>> = [];
    for (let i = 0; i < TASKS; i++) {
      jobs.push(pool.submit(async (): Promise<number> => {
        maxInflight = Math.max(maxInflight, pool.inflight); // inflight-count sampled at task entry
        await new Promise<void>((r) => setTimeout(r, 4 + (i % 5) * 3)); // deterministic stagger 4..16ms
        return i;
      }));
    }
    const done = await Promise.all(jobs);
    await pool.drain(); // drain-verify: queue and in-flight both zero afterwards
    const orderOk = done.every((v, idx) => v === idx);
    const ok = maxInflight <= LIMIT && done.length === TASKS && orderOk && pool.inflight === 0 && pool.queued === 0;
    ctx.log.table([
      {
        limit: LIMIT,
        tasks: TASKS,
        maxInflight,
        completed: done.length,
        inflightAfterDrain: pool.inflight,
        queuedAfterDrain: pool.queued,
        resultsInOrder: orderOk,
        pass: ok,
      },
    ]);
    if (!ok) {
      ctx.log.error(`pool-check failed — max in-flight ${maxInflight} exceeded the limit ${LIMIT} or tasks did not all resolve`);
      return 1;
    }
    ctx.log.info(`pool-check passed — max in-flight ${maxInflight} ≤ ${LIMIT}, all ${TASKS} tasks resolved in submission order, pool drained`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-worker-pool',
  name: 'Worker Pool',
  category: 'security',
  description: 'Pure-logic bounded-concurrency task pool (submit, in-flight counts, drain) with a pool-check command that verifies the in-flight ceiling holds.',
  keywords: ['concurrency', 'pool', 'queue', 'async', 'backpressure'],
  features: [
    { id: 'concurrency-worker-pool:queue-submit', name: 'Queue submit', description: 'submit() queues a promise-factory task and returns its result promise, starting immediately while a slot is free.', kind: 'utility' },
    { id: 'concurrency-worker-pool:max-inflight', name: 'Max in-flight', description: 'The pool never runs more than N tasks at once; pool-check asserts the observed maximum against the limit.', kind: 'command' },
    { id: 'concurrency-worker-pool:drain-verify', name: 'Drain verify', description: 'drain() resolves only after the queue and in-flight counters both reach zero, which pool-check asserts.', kind: 'utility' },
    { id: 'concurrency-worker-pool:inflight-count', name: 'In-flight count', description: 'Live inflight/queued accessors so callers can sample real concurrency, not estimate it.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(poolCheckCommand);
  },
};

export default m;
