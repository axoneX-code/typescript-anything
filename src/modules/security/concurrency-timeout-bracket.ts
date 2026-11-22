import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * concurrency-timeout-bracket — settle-first racing. withTimeout races a
 * promise against a timer; whichever settles first wins, the timer is
 * always cleared in a finally (cleanup-timer), and a late loser rejection
 * can never become unhandled. bracket() wraps sync or async functions the
 * same way. `ta bracket-check` runs fast and slow tasks plus sync and async
 * bracket payloads and verifies fast tasks survive while slow ones fail.
 */

/** Race a promise against a deadline. The timer is cleared whether the promise or the clock wins. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> {
  void promise.catch(() => undefined); // settle-first: a late rejection must never become unhandled
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer); // cleanup-timer: runs on every exit path
  }
}

/** Sync or async fn under a deadline: a synchronous throw becomes a rejection, then races the clock. */
export function bracket<T>(fn: () => T | Promise<T>, ms: number, label = 'bracket'): Promise<T> {
  // sync-wrap: the executor captures a synchronous throw as a rejection before the race starts.
  return withTimeout(new Promise<T>((resolve) => resolve(fn())), ms, label);
}

const bracketCheckCommand: CommandSpec = {
  name: 'bracket-check',
  summary: 'Verify withTimeout/bracket: fast tasks resolve, slow tasks fail with a timeout error, sync and async wraps both work.',
  usage: 'ta bracket-check',
  description: 'Races a 10ms task against a 200ms budget, a 400ms task against an 80ms budget, and wraps sync and async payloads in bracket().',
  run: async (_args, ctx: CliContext): Promise<number> => {
    // fast: settles well inside the budget — value must pass through untouched
    const fast = await withTimeout(
      new Promise<string>((r) => setTimeout(() => r('fast-ok'), 10)),
      200,
      'fast',
    );
    // slow-fail: 400ms of work under an 80ms budget must reject, not hang
    let timedOut = false;
    let slowMs = 0;
    const t0 = performance.now();
    try {
      await withTimeout(
        new Promise<string>((r) => setTimeout(() => r('late'), 400)),
        80,
        'slow',
      );
    } catch (err) {
      timedOut = err instanceof Error && err.message.includes('timed out');
      slowMs = performance.now() - t0; // the race settles at the deadline, not at 400ms
    }
    // sync-wrap: a synchronous return value, and a synchronous throw captured as rejection
    const sync = await bracket((): number => 42, 100, 'sync');
    let syncThrew = false;
    try {
      await bracket((): number => { throw new Error('sync-boom'); }, 100, 'sync-throw');
    } catch (err) {
      syncThrew = err instanceof Error && err.message === 'sync-boom';
    }
    // async payload through bracket
    const asyncVal = await bracket(async (): Promise<string> => 'async-ok', 100, 'async');
    const ok = fast === 'fast-ok' && timedOut && slowMs < 300 && sync === 42 && syncThrew && asyncVal === 'async-ok';
    ctx.log.table([
      {
        fastValue: fast,
        slowTimedOut: timedOut,
        slowSettledMs: Math.round(slowMs),
        syncValue: sync,
        syncThrowCaptured: syncThrew,
        asyncValue: asyncVal,
        pass: ok,
      },
    ]);
    if (!ok) {
      ctx.log.error(`bracket-check failed — fast=${fast}, timedOut=${String(timedOut)} at ${Math.round(slowMs)}ms, sync=${String(sync)}, syncThrow=${String(syncThrew)}, async=${asyncVal}`);
      return 1;
    }
    ctx.log.info(`bracket-check passed — fast resolved, slow rejected in ${Math.round(slowMs)}ms (budget 80ms), sync and async wraps intact`);
    return 0;
  },
};

const m: Module = {
  id: 'concurrency-timeout-bracket',
  name: 'Timeout Bracket',
  category: 'security',
  description: 'withTimeout/bracket primitives that race deadlines against settle-first promises with guaranteed timer cleanup, verified by bracket-check with fast and slow tasks.',
  keywords: ['concurrency', 'timeout', 'race', 'timer', 'deadline'],
  features: [
    { id: 'concurrency-timeout-bracket:settle-first', name: 'Settle first', description: 'Promise and timer race; whichever settles first wins and the loser can never surface as an unhandled rejection.', kind: 'utility' },
    { id: 'concurrency-timeout-bracket:cleanup-timer', name: 'Cleanup timer', description: 'The deadline timer is cleared on every exit path via finally, so no leaked timer keeps the process alive.', kind: 'utility' },
    { id: 'concurrency-timeout-bracket:sync-wrap', name: 'Sync wrap', description: 'bracket() accepts sync or async functions; a synchronous throw is captured as a rejection before the race.', kind: 'utility' },
    { id: 'concurrency-timeout-bracket:slow-fail', name: 'Slow fail', description: 'bracket-check asserts a 400ms task under an 80ms budget rejects at the deadline — measured, not assumed.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(bracketCheckCommand);
  },
};

export default m;
