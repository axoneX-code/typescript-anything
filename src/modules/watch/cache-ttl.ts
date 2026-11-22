import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * cache-ttl — exported TTLCache<K, V>: a default TTL with per-entry
 * overrides, lazy expiry on get(), an explicit sweep(), and size() over the
 * stored entries. `ta ttl-check` proves each path with real short TTLs.
 */

export class TTLCache<K, V> {
  private entries = new Map<K, { value: V; expiresAt: number }>();

  constructor(private readonly defaultTtlMs: number) {}

  put(key: K, value: V, ttlMs?: number): void {
    const ttl = ttlMs !== undefined ? ttlMs : this.defaultTtlMs;
    this.entries.set(key, { value, expiresAt: Date.now() + ttl });
  }

  /** Lazy expiry: an expired entry reads as missing and is removed on read. */
  get(key: K): V | undefined {
    const e = this.entries.get(key);
    if (e === undefined) return undefined;
    if (Date.now() >= e.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return e.value;
  }

  /** Explicit sweep: remove every expired entry now; returns how many went. */
  sweep(): number {
    let removed = 0;
    const now = Date.now();
    for (const [k, e] of this.entries) {
      if (now >= e.expiresAt) {
        this.entries.delete(k);
        removed++;
      }
    }
    return removed;
  }

  /** Entries currently stored (expired-but-unread ones included until swept). */
  size(): number {
    return this.entries.size;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const ttlCheckCommand: CommandSpec = {
  name: 'ttl-check',
  summary: 'TTLCache self-test: per-entry TTLs, lazy expiry on get, explicit sweep, and size accounting with real short timeouts.',
  usage: 'ta ttl-check',
  run: async (_args, ctx: CliContext) => {
    const failures: string[] = [];
    const cache = new TTLCache<string, number>(40);         // default 40ms

    cache.put('default', 1);                                // default TTL
    cache.put('long', 2, 240);                             // per-entry TTL, longer
    cache.put('short', 3, 5);                               // per-entry TTL, shorter

    if (cache.get('default') !== 1) failures.push('get(default) before expiry failed');
    if (cache.get('long') !== 2) failures.push('get(long) before expiry failed');

    await sleep(60);                                       // default(40ms) and short(5ms) expire; long(240ms) lives

    if (cache.get('default') !== undefined) failures.push('lazy-expiry: default entry outlived its TTL');
    if (cache.size() !== 2) failures.push(`size after lazy delete: expected 2 (long + unread short), saw ${cache.size()}`);
    if (cache.get('long') !== 2) failures.push('per-entry-ttl: long entry expired before its 240ms TTL');

    const swept = cache.sweep();                            // sweep-explicit: removes the unread expired 'short'
    if (swept !== 1) failures.push(`sweep removed ${swept} entr${swept === 1 ? 'y' : 'ies'}, expected exactly 1 (short)`);
    if (cache.size() !== 1) failures.push(`size after sweep: expected 1, saw ${cache.size()}`);

    await sleep(220);                                      // 'long' now expires too
    if (cache.get('long') !== undefined) failures.push('per-entry-ttl: long entry outlived its 240ms TTL');
    if (cache.size() !== 0) failures.push(`final size: expected 0, saw ${cache.size()}`);

    ctx.log.table([
      { entry: 'default', ttl: '40ms (default)', outcome: cache.get('default') === undefined ? 'lazy-expired' : 'alive' },
      { entry: 'short', ttl: '5ms (override)', outcome: 'swept' },
      { entry: 'long', ttl: '240ms (override)', outcome: 'outlived both' },
    ]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('TTL cache self-test passed: per-entry TTLs, lazy expiry on get, explicit sweep, size accounting');
    return 0;
  },
};

const m: Module = {
  id: 'cache-ttl',
  name: 'TTL Cache',
  category: 'watch',
  description: 'Exports TTLCache<K, V> with a default TTL plus per-entry overrides, lazy expiry on get, an explicit sweep(), and size accounting, self-tested by `ta ttl-check`.',
  keywords: ['ttl', 'cache', 'expiry', 'sweep', 'lazy'],
  features: [
    { id: 'cache-ttl:per-entry-ttl', name: 'Per-entry TTL', description: 'put(key, value, ttlMs?) overrides the constructor default per entry, so short-lived and long-lived keys coexist.', kind: 'utility' },
    { id: 'cache-ttl:lazy-expiry', name: 'Lazy expiry', description: 'get() checks the deadline, deletes the entry on read, and returns undefined — no background timer is needed.', kind: 'utility' },
    { id: 'cache-ttl:sweep-explicit', name: 'Explicit sweep', description: 'sweep() removes every expired entry immediately (including unread ones) and returns the removed count.', kind: 'utility' },
    { id: 'cache-ttl:ttl-check', name: 'TTL check command', description: '`ta ttl-check` proves default vs per-entry TTLs, lazy deletion, sweep accounting, and final size with real short timeouts.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(ttlCheckCommand);
  },
};

export default m;
