import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * watch-debounce — the shared debounce utility: trailing mode by default, an
 * explicit leading mode, cancel(), flush() and pendingCount(). `ta
 * debounce-check` fires 50 rapid synthetic calls and asserts they collapse
 * into exactly one invocation.
 */

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  /** Drop any pending invocation and re-arm the leading edge. */
  cancel(): void;
  /** Fire the pending invocation immediately (if any); returns whether one fired. */
  flush(): boolean;
  /** 1 while an invocation is deferred, else 0. */
  pendingCount(): number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function debounce<A extends unknown[]>(
  ms: number,
  fn: (...args: A) => void,
  opts: { leading?: boolean } = {},
): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: A | null = null;
  let cooldownUntil = 0;

  const invoke = (): void => {
    if (pendingArgs === null) return;
    const args = pendingArgs;
    pendingArgs = null;
    fn(...args);
  };

  const debounced = (...args: A): void => {
    if (opts.leading === true) {
      const now = Date.now();
      if (now >= cooldownUntil) {
        cooldownUntil = now + Math.max(0, ms);
        if (timer !== null) { clearTimeout(timer); timer = null; }
        pendingArgs = null;
        fn(...args);                                    // leading edge: fire immediately
        return;
      }
      pendingArgs = args;                               // inside the cooldown: trailing edge follows the burst
      if (timer === null) {
        timer = setTimeout((): void => {
          timer = null;
          cooldownUntil = 0;
          invoke();
        }, Math.max(0, ms));
      }
      return;
    }
    pendingArgs = args;                                 // trailing mode: reset the window on every call
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout((): void => {
      timer = null;
      invoke();
    }, Math.max(0, ms));
  };

  return Object.assign(debounced, {
    cancel(): void {
      if (timer !== null) { clearTimeout(timer); timer = null; }
      pendingArgs = null;
      cooldownUntil = 0;
    },
    flush(): boolean {
      if (pendingArgs === null) return false;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      cooldownUntil = 0;
      invoke();
      return true;
    },
    pendingCount(): number {
      return pendingArgs === null ? 0 : 1;
    },
  });
}

const debounceCheckCommand: CommandSpec = {
  name: 'debounce-check',
  summary: 'Fire 50 rapid synthetic calls through debounce() and assert exactly one trailing invocation, leading-mode fire, and cancel/flush behavior.',
  usage: 'ta debounce-check',
  run: async (_args, ctx: CliContext) => {
    const failures: string[] = [];

    // trailing-fire: 50 rapid calls collapse into exactly 1 invocation with the latest args
    let trailingCalls = 0;
    let lastArg: number = -1;
    const t = debounce<[number]>(80, (n) => { trailingCalls++; lastArg = n; });
    for (let i = 0; i < 50; i++) { t(i); await sleep(1); }
    const duringBurst = t.pendingCount();
    await sleep(140);
    if (duringBurst !== 1) failures.push(`pending count during burst: expected 1, saw ${duringBurst}`);
    if (trailingCalls !== 1) failures.push(`trailing invocation count: expected 1, saw ${trailingCalls}`);
    if (lastArg !== 49) failures.push(`trailing invocation used stale args: expected 49, saw ${lastArg}`);

    // leading-mode: first call fires immediately, the follow-up fires on the trailing edge
    let leadingCalls = 0;
    const l = debounce<[string]>(120, () => { leadingCalls++; }, { leading: true });
    l('first');
    const immediate = leadingCalls;
    l('second');
    await sleep(260);
    if (immediate !== 1) failures.push(`leading immediate fire: expected 1, saw ${immediate}`);
    if (leadingCalls !== 2) failures.push(`leading total after trailing follow-up: expected 2, saw ${leadingCalls}`);

    // cancel-flush: cancel drops the pending call; flush fires it synchronously
    let cancelledCalls = 0;
    const c = debounce<[string]>(200, () => { cancelledCalls++; });
    c('never');
    c.cancel();
    await sleep(260);
    if (cancelledCalls !== 0) failures.push(`after cancel the function must not fire, saw ${cancelledCalls}`);
    c('now');
    const flushed = c.flush();
    if (!flushed || cancelledCalls !== 1) failures.push(`flush must fire the pending call synchronously (flushed=${flushed}, fires=${cancelledCalls})`);
    await sleep(40);
    if (cancelledCalls !== 1) failures.push(`post-flush double fire: expected 1, saw ${cancelledCalls}`);

    ctx.log.table([
      { check: 'trailing-fire (50 calls)', got: String(trailingCalls), want: '1' },
      { check: 'leading-mode (immediate+trailing)', got: `${immediate}+${leadingCalls - immediate}`, want: '1+1' },
      { check: 'cancel-flush', got: String(cancelledCalls), want: '1' },
      { check: 'pending-count', got: String(duringBurst), want: '1' },
    ]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('debounce self-test passed: 50 rapid calls → 1 trailing invocation, leading fires immediately, cancel and flush behave');
    return 0;
  },
};

const m: Module = {
  id: 'watch-debounce',
  name: 'Debounce Utility',
  category: 'watch',
  description: 'Exports debounce(ms, fn) with trailing and leading modes plus cancel/flush/pendingCount, self-tested by the `ta debounce-check` command.',
  keywords: ['debounce', 'throttle', 'batching', 'watch'],
  features: [
    { id: 'watch-debounce:trailing-fire', name: 'Trailing fire', description: 'Default mode defers the call until ms of quiet have passed, always with the latest arguments.', kind: 'utility' },
    { id: 'watch-debounce:leading-mode', name: 'Leading mode', description: 'opts.leading fires the first call immediately and lets the trailing edge close the burst after the cooldown.', kind: 'utility' },
    { id: 'watch-debounce:cancel-flush', name: 'Cancel and flush', description: 'cancel() drops the pending invocation and re-arms the leading edge; flush() fires it immediately and reports whether one fired.', kind: 'utility' },
    { id: 'watch-debounce:pending-count', name: 'Pending count', description: 'pendingCount() reports 1 while an invocation is deferred, letting callers assert collapse behavior mid-burst.', kind: 'utility' },
    { id: 'watch-debounce:fifty-collapse', name: 'Fifty-call collapse', description: '`ta debounce-check` fires 50 rapid synthetic calls and asserts exactly one trailing invocation plus leading/cancel/flush semantics.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(debounceCheckCommand);
  },
};

export default m;
