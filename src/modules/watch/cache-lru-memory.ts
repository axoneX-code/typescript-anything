import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * cache-lru-memory — exported LRU<K, V>: a Map-backed bounded cache where
 * get/put refresh recency, peek does not, and insertion order exposes the
 * eviction order. `ta lru-check` verifies that order across 1000 items.
 */

export class LRU<K, V> {
  private map = new Map<K, V>();
  readonly capacity: number;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`LRU capacity must be a positive integer, got ${capacity}`);
    }
    this.capacity = capacity;
  }

  /** Read and refresh recency; undefined for missing keys. */
  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const v = this.map.get(key)!;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  put(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
  }

  /** Read without touching recency. */
  peek(key: K): V | undefined {
    return this.map.get(key);
  }

  delete(key: K): boolean {
    return this.map.delete(key);
  }

  size(): number {
    return this.map.size;
  }

  /** Keys oldest → newest (insertion order of the backing Map). */
  keys(): K[] {
    return [...this.map.keys()];
  }
}

const lruCheckCommand: CommandSpec = {
  name: 'lru-check',
  summary: 'Verify LRU eviction order across 1000 items: capacity evicts the oldest, gets refresh recency, and peek does not.',
  usage: 'ta lru-check',
  run: async (_args, ctx: CliContext) => {
    const failures: string[] = [];
    const lru = new LRU<number, string>(500);

    // capacity-evict: inserting 1000 items into capacity 500 evicts the first 500
    for (let i = 0; i < 1000; i++) lru.put(i, `v${i}`);
    if (lru.size() !== 500) failures.push(`size after 1000 puts: expected 500, saw ${lru.size()}`);
    if (lru.peek(0) !== undefined) failures.push('key 0 survived the capacity-evict (should be evicted)');
    if (lru.peek(999) !== 'v999') failures.push('newest key 999 missing after capacity-evict');

    // recency-update: touch every survivor newest→oldest so 999 becomes least-recent
    for (let i = 999; i >= 500; i--) lru.get(i);
    const order = lru.keys();
    if (order[0] !== 999 || order[order.length - 1] !== 500) {
      failures.push(`order after reverse gets: expected [999 … 500], saw [${order[0]} … ${order[order.length - 1]}]`);
    }

    // the next put must evict 999 (least-recent), proving get refreshed everyone else
    lru.put(1000, 'v1000');
    if (lru.peek(999) !== undefined) failures.push('least-recent key 999 survived (recency-update not honored)');
    if (lru.peek(500) !== 'v500') failures.push('most-recent key 500 was evicted instead of 999');

    // peek-nontouch: peeking 998 (now the oldest) must NOT save it from eviction
    lru.peek(998);
    lru.put(1001, 'v1001');
    if (lru.peek(998) !== undefined) failures.push('peek refreshed recency: 998 survived (peek must not touch)');
    if (lru.peek(997) !== 'v997') failures.push('peek-nontouch eviction picked the wrong key (997 gone, expected 998)');

    ctx.log.table([
      { capacity: '500', inserted: '1000', size: String(lru.size()), firstEvicted: '0-499', lastEvicted: '998' },
    ]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('LRU self-test passed: capacity evicts oldest keys, gets refresh recency, peek never touches, order verified on 1000 items');
    return 0;
  },
};

const m: Module = {
  id: 'cache-lru-memory',
  name: 'In-Memory LRU',
  category: 'watch',
  description: 'Exports a capacity-bounded LRU<K, V> Map cache whose get/put refresh recency while peek does not, verified on 1000 items by `ta lru-check`.',
  keywords: ['lru', 'cache', 'eviction', 'recency', 'memory'],
  features: [
    { id: 'cache-lru-memory:recency-update', name: 'Recency update', description: 'get() and put() move a key to the most-recent position so the eviction candidate is always the least-recently used key.', kind: 'utility' },
    { id: 'cache-lru-memory:capacity-evict', name: 'Capacity eviction', description: 'Inserting beyond capacity evicts the oldest entry immediately; the constructor rejects non-positive or non-integer capacities.', kind: 'utility' },
    { id: 'cache-lru-memory:peek-nontouch', name: 'Peek without touch', description: 'peek() returns the value without refreshing recency, so peeked keys remain eviction candidates.', kind: 'utility' },
    { id: 'cache-lru-memory:order-verify', name: 'Order verification', description: '`ta lru-check` inserts 1000 items and asserts the eviction sequence 0-499, then 999, then 998 matches the recorded recency exactly.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(lruCheckCommand);
  },
};

export default m;
