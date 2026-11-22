import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-rate-limit — token bucket. take(n) is synchronous and
 * refuses instantly when tokens are short; takeBlocking(n) waits until the
 * refill rate has produced enough tokens. `ta rate-check` drives a
 * burst-then-throttle pattern: drain the bucket in one burst, watch an
 * immediate take get refused, measure refill latency and a blocking take,
 * with generous tolerances for CI machines.
 */

/** Classic token bucket: capacity tokens, refillPerSec added per second. */
export class TokenBucket {
  private tokens: number;
  private lastMs: number;
  private readonly capacity: number;
  private readonly refillPerSec: number;

  constructor(capacity: number, refillPerSec: number) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.tokens = capacity;
    this.lastMs = performance.now();
  }

  get size(): number {
    return this.capacity;
  }

  /** Refill credit accrued since the last touch (refill-rate). */
  private refill(): void {
    const now = performance.now();
    const add = ((now - this.lastMs) / 1000) * this.refillPerSec;
    if (add > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + add);
      this.lastMs = now;
    }
  }

  get available(): number {
    this.refill();
    return this.tokens;
  }

  /** token-take: instant, non-blocking — true iff the tokens were there. */
  take(n = 1): boolean {
    this.refill();
    if (this.tokens >= n) {
      this.tokens -= n;
      return true;
    }
    return false;
  }

  /** blocking-wait: park (in small steps) until refill makes the take possible. */
  async takeBlocking(n = 1): Promise<void> {
    for (;;) {
      if (this.take(n)) return;
      await new Promise<void>((r) => setTimeout(r, 5));
    }
  }
}

const rateCheckCommand: CommandSpec = {
  name: 'rate-check',
  summary: 'Verify token-bucket burst-then-throttle behavior: full burst, immediate refusal, refill latency, and a blocking take.',
  usage: 'ta rate-check',
  description: 'Fills a 5-token / 20-per-second bucket, drains it in a burst, proves the next take is refused, then measures when refill reopens the tap and how long a blocking take waits.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const CAP = 5;
    const RATE = 20; // tokens per second — one token per ~50ms
    const bucket = new TokenBucket(CAP, RATE);
    const burst: boolean[] = [];
    for (let i = 0; i < CAP; i++) burst.push(bucket.take()); // burst-then-throttle, phase 1: burst
    const throttled = bucket.take(); // phase 2: throttled immediately after the burst
    const throttleStart = performance.now();
    let refilled = false;
    // refill-rate: poll until one token exists again — nominally ~50ms, CI tolerance 2s
    while (!refilled && performance.now() - throttleStart < 2000) {
      if (bucket.take()) refilled = true;
      else await new Promise<void>((r) => setTimeout(r, 10));
    }
    const refillMs = performance.now() - throttleStart;
    const blockStart = performance.now();
    await bucket.takeBlocking(CAP); // blocking-wait: waits for five tokens at the refill rate
    const blockMs = performance.now() - blockStart;
    const ok = burst.every((t) => t) && !throttled && refilled && refillMs >= 10 && refillMs < 2000 && blockMs > 0 && blockMs < 5000;
    ctx.log.table([
      {
        capacity: CAP,
        refillPerSec: RATE,
        burstTaken: burst.filter((t) => t).length,
        throttledAfterBurst: throttled,
        refillMs: Math.round(refillMs),
        blockingWaitMs: Math.round(blockMs),
        pass: ok,
      },
    ]);
    if (!ok) {
      ctx.log.error(`rate-check failed — burst ${burst.filter((t) => t).length}/${CAP}, throttled=${String(throttled)}, refilled=${String(refilled)} in ${Math.round(refillMs)}ms, blocking ${Math.round(blockMs)}ms`);
      return 1;
    }
    ctx.log.info(`rate-check passed — burst of ${CAP} admitted, next take throttled, refill reopened in ${Math.round(refillMs)}ms, blocking take waited ${Math.round(blockMs)}ms`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-rate-limit',
  name: 'Token Bucket Rate Limit',
  category: 'security',
  description: 'Token bucket with synchronous take, blocking take, and measured refill, verified by rate-check as a burst-then-throttle pattern with CI-generous tolerances.',
  keywords: ['concurrency', 'rate-limit', 'token-bucket', 'throttle', 'burst'],
  features: [
    { id: 'concurrency-rate-limit:token-take', name: 'Token take', description: 'take(n) consumes n tokens instantly and returns false the moment the bucket is short — no waiting.', kind: 'utility' },
    { id: 'concurrency-rate-limit:blocking-wait', name: 'Blocking wait', description: 'takeBlocking(n) parks the caller in small steps until the refill has produced n tokens.', kind: 'utility' },
    { id: 'concurrency-rate-limit:refill-rate', name: 'Refill rate', description: 'Continuous per-second refill credited against elapsed time and capped at capacity; rate-check measures it live.', kind: 'utility' },
    { id: 'concurrency-rate-limit:burst-then-throttle', name: 'Burst then throttle', description: 'rate-check drains capacity in one burst, proves the immediate next take is throttled, then confirms recovery.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(rateCheckCommand);
  },
};

export default m;
