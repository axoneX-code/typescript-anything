import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * state-cache — content-addressed cache under .ta/state-cache/: the key IS
 * the sha256 of the content, entries carry TTL expiry + LRU bookkeeping
 * (hits, lastUsed) in an index.json, and a byte cap evicts the
 * least-recently-used entry. A gate check exercises the whole contract in a
 * sandbox and maintains a long-TTL site entry in the real cache.
 */

interface Entry { bytes: number; createdAt: number; expiresAt: number; hits: number; lastUsed: number }
interface Index { entries: Record<string, Entry> }

async function readIndex(dir: string): Promise<Index> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(dir, 'index.json'), 'utf8')) as Record<string, unknown>;
    return { entries: raw['entries'] && typeof raw['entries'] === 'object' ? (raw['entries'] as Record<string, Entry>) : {} };
  } catch {
    return { entries: {} };
  }
}

async function writeIndex(dir: string, index: Index): Promise<void> {
  await fsp.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `index.json.tmp-${process.pid}`);
  await fsp.writeFile(tmp, JSON.stringify(index, null, 2), 'utf8');
  await fsp.rename(tmp, path.join(dir, 'index.json'));
}

/** content-addressing: the key is the sha256 of the content itself. */
function contentKey(content: string): string {
  return createHash('sha256').update(content).digest('hex');
}

interface PutResult { key: string; evicted: string[] }

/** Store content under its own digest with a TTL; enforce the byte cap by evicting LRU entries. */
async function put(dir: string, content: string, ttlMs: number, capBytes?: number): Promise<PutResult> {
  const key = contentKey(content);
  const file = path.join(dir, `${key}.txt`);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(file, content, 'utf8');
  const index = await readIndex(dir);
  const prev = index.entries[key];
  const now = Date.now();
  index.entries[key] = {
    bytes: Buffer.byteLength(content, 'utf8'),
    createdAt: prev ? prev.createdAt : now,
    expiresAt: now + ttlMs,
    hits: prev ? prev.hits : 0,
    lastUsed: now,
  };
  const evicted: string[] = [];
  if (capBytes !== undefined) {
    let total = Object.values(index.entries).reduce((s, e) => s + e.bytes, 0);
    while (total > capBytes) {
      let victim: string | null = null;
      let oldest = Infinity;
      for (const [k, e] of Object.entries(index.entries)) {
        if (k === key) continue;
        if (e.lastUsed < oldest) { oldest = e.lastUsed; victim = k; }
      }
      if (victim === null) break;
      total -= index.entries[victim].bytes;
      evicted.push(victim);
      await fsp.rm(path.join(dir, `${victim}.txt`), { force: true }).catch(() => undefined);
      delete index.entries[victim];
    }
  }
  await writeIndex(dir, index);
  return { key, evicted };
}

/** Fetch by digest: expired entries are pruned (ttl-expiry); hits bump LRU bookkeeping. */
async function get(dir: string, key: string): Promise<string | null> {
  const index = await readIndex(dir);
  const entry = index.entries[key];
  if (entry === undefined) return null;
  const now = Date.now();
  if (now > entry.expiresAt) {
    await fsp.rm(path.join(dir, `${key}.txt`), { force: true }).catch(() => undefined);
    delete index.entries[key];
    await writeIndex(dir, index);
    return null;
  }
  entry.hits += 1;
  entry.lastUsed = now;
  await writeIndex(dir, index);
  try {
    return await fsp.readFile(path.join(dir, `${key}.txt`), 'utf8');
  } catch {
    return null;
  }
}

const cacheCheck: GateCheck = {
  id: 'state-cache:content-addressed',
  name: 'Content-addressed cache',
  severity: 'warn',
  description: 'Exercises sha256-keyed put/get with TTL expiry, LRU eviction under a byte cap, and stable content addressing in a sandbox, plus a long-TTL site entry in the real .ta/state-cache.',
  async run(gctx: GateContext): Promise<CheckResult> {
    const id = 'state-cache:content-addressed';
    try {
      const base = path.join(gctx.config.artifactsDir, 'state-cache');
      const sandbox = path.join(base, 'selftest');
      await fsp.rm(sandbox, { recursive: true, force: true });
      await fsp.mkdir(sandbox, { recursive: true });
      const failures: string[] = [];

      const a = await put(sandbox, 'alpha-value', 60_000, 24);
      const b = await put(sandbox, 'beta-value0', 60_000, 24);
      if (a.key === b.key) failures.push('distinct contents collided on one key');
      if ((await get(sandbox, a.key)) !== 'alpha-value') failures.push('fresh entry missed');
      await get(sandbox, a.key); // touch alpha so beta becomes the LRU entry

      const c = await put(sandbox, 'gamma-value', 60_000, 24);
      if (!c.evicted.includes(b.key)) failures.push('byte cap did not evict the least-recently-used entry');
      if ((await get(sandbox, b.key)) !== null) failures.push('evicted entry is still readable');
      if ((await get(sandbox, a.key)) !== 'alpha-value') failures.push('surviving entry content mismatch');

      const a2 = await put(sandbox, 'alpha-value', 60_000, 24);
      if (a2.key !== a.key) failures.push('content addressing unstable for identical content');

      await put(sandbox, 'ephemeral', 40, 1 << 20);
      await new Promise<void>((r) => setTimeout(r, 70));
      if ((await get(sandbox, contentKey('ephemeral'))) !== null) failures.push('expired entry served instead of pruned');

      // site entry: stable content, 7-day TTL, on the real cache dir (never sandboxed away)
      const site = JSON.stringify({ root: gctx.config.root, entry: gctx.config.entry, kind: 'gate-site' });
      const s = await put(base, site, 7 * 24 * 3_600_000);
      const siteHit = await get(base, s.key);
      if (siteHit !== site) failures.push('site entry round-trip failed');

      const details: string[] = [
        `sandbox: sha256 keys — alpha ${a.key.slice(0, 12)}…, beta ${b.key.slice(0, 12)}…`,
        `sandbox: 24-byte cap evicted ${c.evicted.length} LRU entry(es) while survivors stayed readable`,
        'sandbox: entry with 40ms TTL was pruned after expiry, not served',
        `site: long-TTL entry ${siteHit !== null ? 'hit' : 'miss'} at ${s.key.slice(0, 12)}… on .ta/state-cache`,
      ];
      if (failures.length > 0) {
        return { check: id, status: 'fail', severity: 'warn', summary: `content cache self-test failed (${failures.length} step(s))`, details: [...failures, ...details] };
      }
      return { check: id, status: 'pass', severity: 'warn', summary: 'content cache self-test passed: sha256 addressing, TTL expiry, LRU byte-cap eviction, stable keys', details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'state-cache',
  name: 'Content Cache',
  category: 'state',
  description: 'Content-addressed cache under .ta/state-cache with sha256 keys, TTL expiry, LRU eviction under a byte cap, and a gate check that exercises all of it plus a persistent site entry.',
  keywords: ['cache', 'sha256', 'ttl', 'lru', 'content-addressed'],
  features: [
    { id: 'state-cache:content-addressing', name: 'Content addressing', description: 'put() keys are the sha256 digest of the content itself, so identical content always maps to one stable entry file and index record.', kind: 'utility' },
    { id: 'state-cache:ttl-expiry', name: 'TTL expiry', description: 'Every entry records expiresAt = now + ttl; get() past the expiry prunes the entry file and index record instead of serving it.', kind: 'detector' },
    { id: 'state-cache:size-cap', name: 'Size cap', description: 'A byte cap on total cached content is enforced on every put by evicting entries until the cache is under budget.', kind: 'policy' },
    { id: 'state-cache:lru', name: 'LRU tracking', description: 'Each entry tracks hits and lastUsed; get() refreshes recency, and eviction under the cap always removes the least-recently-used entry first.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(cacheCheck);
  },
};

export default m;
