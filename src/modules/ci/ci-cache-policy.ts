import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module, ModuleContext } from '../../types.js';

/**
 * ci-cache-policy — a gate check that derives deterministic cache keys:
 * sha256 over the detected package manager + package.json + lockfile, an
 * exact key plus a prefix restore-key chain, and a real prune of stale
 * entries (older than 14 days) from the .ta/cache directory. The key lands
 * in the shared store for other ci modules to consume.
 */

const PRUNE_AFTER_DAYS = 14;
const LOCKFILES: ReadonlyArray<{ file: string; pm: string }> = [
  { file: 'package-lock.json', pm: 'npm' },
  { file: 'pnpm-lock.yaml', pm: 'pnpm' },
  { file: 'yarn.lock', pm: 'yarn' },
];

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'warn', summary, details };
}

function detectPm(files: string[]): { pm: string; lock: string } {
  for (const { file, pm } of LOCKFILES) {
    if (files.includes(file)) return { pm, lock: file };
  }
  return { pm: 'npm', lock: '' };
}

const m: Module = {
  id: 'ci-cache-policy',
  name: 'Cache Policy',
  category: 'ci',
  description: 'A gate check that computes deterministic CI cache keys (lockfile + package.json hash) with a restore-key prefix chain, and prunes stale .ta/cache entries.',
  keywords: ['cache', 'key', 'restore-keys', 'prune', 'lockfile', 'hash'],
  features: [
    { id: 'ci-cache-policy:hash-inputs', name: 'Hash inputs', description: 'Hashes the detected package manager name, package.json text, and lockfile text with sha256; a missing lockfile downgrades the check to warn (non-reproducible installs).', kind: 'check' },
    { id: 'ci-cache-policy:key-emit', name: 'Key emit', description: 'Emits the exact key ta-<pm>-<16 hex chars> and publishes it in the shared store as ci-cache-policy:cache-key for other ci modules.', kind: 'utility' },
    { id: 'ci-cache-policy:restore-keys', name: 'Restore keys', description: 'Emits the fallback prefix chain [ta-<pm>-, ta-] — most-specific first — so a cold key can still restore the previous cache generation.', kind: 'policy' },
    { id: 'ci-cache-policy:prune', name: 'Prune', description: 'Scans <artifactsDir>/cache, deletes files untouched for more than 14 days, and reports bytes scanned plus entries pruned/kept.', kind: 'check' },
  ],
  register(ctx: ModuleContext) {
    const store = ctx.store;
    const check: GateCheck = {
      id: 'ci-cache-policy:cache-keys',
      name: 'Deterministic cache keys',
      severity: 'warn',
      description: 'Derives lockfile-keyed cache keys with restore prefixes and prunes stale .ta/cache entries.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'ci-cache-policy:cache-keys';
        try {
          let files: string[] = [];
          try {
            files = gctx.listFiles('.', () => true);
          } catch {
            files = [];
          }
          const { pm, lock } = detectPm(files);
          const pkgText = gctx.readFileText('package.json') ?? '';
          const lockText = lock ? (gctx.readFileText(lock) ?? '') : '';
          const digest = createHash('sha256').update(`${pm}\n${pkgText}\n${lockText}`).digest('hex');
          const key = `ta-${pm}-${digest.slice(0, 16)}`;
          const restoreKeys = [`ta-${pm}-`, 'ta-'];
          try {
            store.set('ci-cache-policy:cache-key', { key, restoreKeys, lockfile: lock || '(none)' });
          } catch {
            /* store unavailable — the key is still reported below */
          }
          const details: string[] = [
            `hash inputs: ${lock ? `${lock} + package.json` : 'package.json only (NO lockfile — installs are not reproducible)'} hashed with sha256`,
            `cache key: ${key}`,
            `restore keys: ${restoreKeys.join(' → ')} (prefix chain, most-specific first)`,
          ];
          const artDir = path.isAbsolute(gctx.config.artifactsDir) ? gctx.config.artifactsDir : path.join(gctx.projectRoot, gctx.config.artifactsDir);
          const cacheDir = path.join(artDir, 'cache');
          let pruned = 0;
          let kept = 0;
          let bytes = 0;
          try {
            const cutoff = Date.now() - PRUNE_AFTER_DAYS * 86400000;
            for (const entry of await fsp.readdir(cacheDir)) {
              const file = path.join(cacheDir, entry);
              const st = await fsp.stat(file).catch(() => null);
              if (st === null || !st.isFile()) continue;
              bytes += st.size;
              if (st.mtimeMs < cutoff) {
                await fsp.rm(file, { force: true });
                pruned++;
              } else {
                kept++;
              }
            }
          } catch {
            /* no cache directory yet — nothing to prune */
          }
          details.push(`prune: ${pruned} entr${pruned === 1 ? 'y' : 'ies'} removed (older than ${PRUNE_AFTER_DAYS} days), ${kept} kept, ${(bytes / 1024).toFixed(0)} KiB scanned in ${path.relative(gctx.projectRoot, cacheDir) || 'cache'}`);
          if (!lock) return res(id, 'warn', 'cache key derived without a lockfile — pin a lockfile for reproducible keys', details);
          return res(id, 'pass', `cache key ${key} derived from ${lock} + package.json`, details);
        } catch (err) {
          return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
