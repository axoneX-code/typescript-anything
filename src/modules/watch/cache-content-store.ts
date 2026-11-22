import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { readJson, sha256Hex, writeJson } from '../../util.js';

/**
 * cache-content-store — exported ContentStore: init(dir), put(key, text)
 * writes the content to a sha256-addressed file under <dir>/store/ and
 * returns the hash; get/has read it back; stats() reports count and bytes;
 * LRU eviction trims least-recent keys at maxBytes. `ta store-check` runs
 * the self-test under .ta/store-check.
 */

export interface StoreStats { count: number; bytes: number }

interface IndexRow { key: string; hash: string; at: number }

export class ContentStore {
  private dir: string | null = null;
  private readonly maxBytes: number;
  private clock = 0;
  private entries = new Map<string, { hash: string; at: number }>();
  private refs = new Map<string, number>();
  private sizes = new Map<string, number>();

  constructor(maxBytes = 1_048_576) {
    this.maxBytes = maxBytes;
  }

  /** Point the store at a directory; reloads the persisted index.json. */
  async init(dir: string): Promise<void> {
    this.dir = dir;
    await fsp.mkdir(path.join(dir, 'store'), { recursive: true });
    const meta = await readJson(path.join(dir, 'index.json'));
    const rows = Array.isArray(meta?.entries) ? (meta?.entries as unknown[]) : [];
    for (const row of rows) {
      const r = row as Partial<IndexRow>;
      if (typeof r.key !== 'string' || typeof r.hash !== 'string') continue;
      const st = await fsp.stat(this.contentFile(r.hash)).catch(() => null);
      if (!st) continue;                                     // content already evicted — drop the key
      this.entries.set(r.key, { hash: r.hash, at: typeof r.at === 'number' ? r.at : ++this.clock });
      this.sizes.set(r.hash, st.size);
      this.refs.set(r.hash, (this.refs.get(r.hash) ?? 0) + 1);
      if (typeof r.at === 'number') this.clock = Math.max(this.clock, r.at);
    }
  }

  /** Store text under its sha256; returns the hash. Evicts least-recent keys while over budget. */
  async put(key: string, text: string): Promise<string> {
    const hash = sha256Hex(text);
    const prev = this.entries.get(key);
    if (prev) {
      if (prev.hash === hash) {
        this.entries.set(key, { hash, at: ++this.clock });
        return hash;
      }
      this.unref(prev.hash);                                 // the key now points at different content
    }
    let size = this.sizes.get(hash);
    if (size === undefined) {
      await fsp.writeFile(this.contentFile(hash), text, 'utf8');
      size = Buffer.byteLength(text, 'utf8');
      this.sizes.set(hash, size);
    }
    this.entries.set(key, { hash, at: ++this.clock });
    this.refs.set(hash, (this.refs.get(hash) ?? 0) + 1);
    await this.evictIfNeeded();
    return hash;
  }

  async get(key: string): Promise<string | null> {
    const ent = this.entries.get(key);
    if (!ent) return null;
    const text = await fsp.readFile(this.contentFile(ent.hash), 'utf8').catch(() => null);
    if (text === null) return null;
    ent.at = ++this.clock;                                   // LRU recency bump on read
    return text;
  }

  async has(key: string): Promise<boolean> {
    const ent = this.entries.get(key);
    if (!ent) return false;
    return fsp.access(this.contentFile(ent.hash)).then(() => true, () => false);
  }

  stats(): StoreStats {
    return { count: this.entries.size, bytes: this.totalBytes() };
  }

  /** Persist the key → hash index so a later init() can reuse the store. */
  async flush(): Promise<void> {
    if (this.dir === null) throw new Error('ContentStore.init(dir) must run before flush()');
    const rows: IndexRow[] = [...this.entries.entries()].map(([key, e]) => ({ key, hash: e.hash, at: e.at }));
    await writeJson(path.join(this.dir, 'index.json'), { version: 1, entries: rows });
  }

  private contentFile(hash: string): string {
    if (this.dir === null) throw new Error('ContentStore.init(dir) must run first');
    return path.join(this.dir, 'store', hash);
  }

  private totalBytes(): number {
    let bytes = 0;
    for (const s of this.sizes.values()) bytes += s;
    return bytes;
  }

  private async evictIfNeeded(): Promise<void> {
    while (this.totalBytes() > this.maxBytes && this.entries.size > 1) {
      let oldestKey: string | null = null;
      let oldestAt = Infinity;
      for (const [k, e] of this.entries) if (e.at < oldestAt) { oldestAt = e.at; oldestKey = k; }
      if (oldestKey === null) break;
      const ent = this.entries.get(oldestKey)!;
      this.entries.delete(oldestKey);
      this.unref(ent.hash);                                  // deletes the content file when the last key drops it
    }
  }

  private unref(hash: string): void {
    const n = (this.refs.get(hash) ?? 1) - 1;
    if (n > 0) { this.refs.set(hash, n); return; }
    this.refs.delete(hash);
    this.sizes.delete(hash);
    void fsp.rm(this.contentFile(hash), { force: true }).catch(() => undefined);
  }
}

const storeCheckCommand: CommandSpec = {
  name: 'store-check',
  summary: 'ContentStore self-test under .ta/store-check: put/get round-trips, sha addressing, LRU eviction at the byte budget, stats, and index reload.',
  usage: 'ta store-check',
  run: async (_args, ctx: CliContext) => {
    const dir = path.join(ctx.config.artifactsDir, 'store-check');
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const blob = (ch: string): string => ch.repeat(768);    // 768 bytes per value
    const budget = 2 * 768;
    const store = new ContentStore(budget);
    await store.init(dir);
    const failures: string[] = [];

    const hA = await store.put('a', blob('a'));
    await store.put('b', blob('b'));
    if (hA !== sha256Hex(blob('a'))) failures.push('put(a) did not return the sha256 of the content (sha-addressed)');
    if (await store.get('a') !== blob('a')) failures.push('get(a) round-trip failed (put-get)');

    await store.put('c', blob('c'));                        // 3 x 768 > budget → evict least-recent key ('b')
    if (await store.get('b') !== null) failures.push('lru-evict: stale key b survived past the budget');
    const s1 = store.stats();
    if (s1.count !== 2 || s1.bytes !== budget) failures.push(`stats after eviction: expected count 2 / bytes ${budget}, saw ${s1.count} / ${s1.bytes}`);

    await store.put('d', blob('d'));                        // evicts 'a' (recency-bumped by the get above)
    if (await store.get('a') !== null) failures.push('lru-evict: recently-read key a was evicted before stale keys');
    await store.flush();

    const reloaded = new ContentStore(budget);
    await reloaded.init(dir);                                // index.json restores the surviving keys
    if (await reloaded.get('d') !== blob('d')) failures.push('index reload: get(d) failed after re-init from index.json');

    const s2 = store.stats();
    ctx.log.table([{ budget: String(budget), count: String(s2.count), bytes: String(s2.bytes), hashA: `${hA.slice(0, 12)}…` }]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info('content store self-test passed: sha-addressed writes, put/get round-trips, LRU eviction at maxBytes, stats, index reload');
    return 0;
  },
};

const m: Module = {
  id: 'cache-content-store',
  name: 'Content Store',
  category: 'watch',
  description: 'A sha256-addressed content store under .ta with put/get/has, count+bytes stats, and LRU eviction at a byte budget, self-tested by `ta store-check`.',
  keywords: ['cache', 'content-addressed', 'sha256', 'lru', 'store'],
  features: [
    { id: 'cache-content-store:sha-addressed', name: 'Sha addressed', description: 'put(key, text) writes the bytes to <dir>/store/<sha256-of-content> and returns that hash, so identical content is stored once.', kind: 'utility' },
    { id: 'cache-content-store:put-get', name: 'Put / get', description: 'get(key) returns the exact stored text or null, bumping LRU recency; has(key) checks key and backing file presence.', kind: 'utility' },
    { id: 'cache-content-store:lru-evict', name: 'LRU eviction', description: 'While total bytes exceed maxBytes the least-recently used keys are evicted (content file removed once the last key drops it); one entry is always kept.', kind: 'utility' },
    { id: 'cache-content-store:stats', name: 'Stats', description: 'stats() reports {count, bytes} from the live key set and unique content sizes; flush()/init() persist and reload the index.', kind: 'utility' },
    { id: 'cache-content-store:self-test', name: 'Self-test command', description: '`ta store-check` exercises budget overflow, eviction order driven by gets, stats, and a reload from index.json.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(storeCheckCommand);
  },
};

export default m;
