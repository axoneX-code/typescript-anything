import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-prebuilt-cache — gate check managing a prebuilt native-binary
 * cache keyed by an ABI fingerprint (node ABI + napi version + platform +
 * arch + build flags, sha256-truncated): .node binaries found in the
 * project are stored with sha256 manifests, missing local binaries are
 * restored from a cache hit, and every cached entry is re-verified against
 * its recorded hash on each run.
 */

interface CacheEntry { rel: string; name: string; bytes: number; sha256: string }
interface CacheManifest { key: string; label: string; createdAt: string; files: CacheEntry[] }

function sha256File(abs: string): string {
  return createHash('sha256').update(readFileSync(abs)).digest('hex');
}

function fingerprint(gctx: GateContext): { key: string; label: string } {
  const raw = gctx.config.raw;
  const flags = typeof raw.prebuiltFlags === 'string' ? raw.prebuiltFlags : '';
  const napi = process.versions.napi ?? '0';
  const abi = process.versions.modules ?? '0';
  const label = `abi${abi}-napi${napi}-${process.platform}-${process.arch}`;
  const key = createHash('sha256').update(`${label}|${flags}`).digest('hex').slice(0, 16);
  return { key, label };
}

function cacheDir(gctx: GateContext): string {
  return path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'prebuilt-cache');
}

function readManifest(dir: string): CacheManifest | null {
  const file = path.join(dir, 'manifest.json');
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      const r = v as Record<string, unknown>;
      if (typeof r.key === 'string' && Array.isArray(r.files)) {
        return { key: r.key, label: typeof r.label === 'string' ? r.label : '', createdAt: typeof r.createdAt === 'string' ? r.createdAt : '', files: r.files.filter((f): f is CacheEntry => typeof f === 'object' && f !== null && typeof (f as CacheEntry).rel === 'string') };
      }
    }
  } catch { /* no manifest yet — first store */ }
  return null;
}

const m: Module = {
  id: 'interop-prebuilt-cache',
  name: 'Prebuilt Cache',
  category: 'interop',
  description: 'A prebuilt native-binary cache keyed by the ABI fingerprint (node ABI, napi version, platform, arch, build flags): binaries are stored with sha256 manifests, restored on cache hits, and re-verified every gate run.',
  keywords: ['prebuilt', 'cache', 'abi', 'native', 'sha256', 'restore'],
  features: [
    { id: 'interop-prebuilt-cache:cache-key', name: 'Cache key', description: 'The key is a sha256-truncated ABI fingerprint (node modules version + napi + platform + arch + optional prebuiltFlags from config.raw) with a human-readable label.', kind: 'utility' },
    { id: 'interop-prebuilt-cache:store', name: 'Store', description: 'Every project .node binary (node_modules and .ta excluded) is copied into the keyed cache directory with byte size and sha256 recorded in the manifest.', kind: 'check' },
    { id: 'interop-prebuilt-cache:restore', name: 'Restore', description: 'When local binaries are missing but a cache-hit manifest exists, each recorded binary is copied back to its original relative path and counted as restored.', kind: 'check' },
    { id: 'interop-prebuilt-cache:verify', name: 'Verify', description: 'Each cached file is re-hashed and size-compared against the manifest entry on every run; any mismatch fails the check as a corrupted cache entry.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-prebuilt-cache:state',
      name: 'Prebuilt binary cache state',
      severity: 'error',
      description: 'Stores, restores, and verifies prebuilt native binaries against the ABI-keyed cache.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-prebuilt-cache:state';
        try {
          const { key, label } = fingerprint(gctx);
          const dir = path.join(cacheDir(gctx), key);
          const details: string[] = [`cache key ${key} (${label})`];
          const nodeFiles = gctx.listFiles('.', (rel) => rel.endsWith('.node'));
          const previous = readManifest(dir);
          let stored = 0;
          let restored = 0;
          let mismatches = 0;

          if (nodeFiles.length > 0) {
            mkdirSync(dir, { recursive: true });
            const entries: CacheEntry[] = [];
            for (const rel of nodeFiles) {
              const src = path.resolve(gctx.projectRoot, rel);
              const name = path.basename(rel);
              try {
                const bytes = statSync(src).size;
                copyFileSync(src, path.join(dir, name));
                entries.push({ rel, name, bytes, sha256: sha256File(src) });
                stored++;
              } catch (err) {
                details.push(`store failed for ${rel}: ${err instanceof Error ? err.message : String(err)}`);
              }
            }
            writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify({ key, label, createdAt: new Date().toISOString(), files: entries } satisfies CacheManifest, null, 2)}\n`, 'utf8');
            details.push(`stored ${stored} binary(ies) under the ABI key`);
          } else if (previous !== null) {
            mkdirSync(dir, { recursive: true });
            for (const entry of previous.files) {
              const target = path.resolve(gctx.projectRoot, entry.rel);
              const cached = path.join(dir, entry.name);
              if (!existsSync(target) && existsSync(cached)) {
                copyFileSync(cached, target);
                restored++;
                details.push(`restored ${entry.rel} from cache`);
              }
            }
            if (restored === 0) details.push('no missing local binaries to restore');
          }

          const manifest = readManifest(dir);
          if (manifest !== null) {
            for (const entry of manifest.files) {
              const cached = path.join(dir, entry.name);
              if (!existsSync(cached)) {
                mismatches++;
                details.push(`cache entry ${entry.name} vanished from the key directory`);
                continue;
              }
              const bytes = statSync(cached).size;
              const hash = sha256File(cached);
              if (bytes !== entry.bytes || hash !== entry.sha256) {
                mismatches++;
                details.push(`cache entry ${entry.name} corrupted: manifest ${entry.sha256}/${entry.bytes}B, on disk ${hash}/${bytes}B`);
              }
            }
          }

          try {
            const artFile = path.resolve(gctx.projectRoot, gctx.config.artifactsDir, 'prebuilt-cache.json');
            mkdirSync(path.dirname(artFile), { recursive: true });
            writeFileSync(artFile, `${JSON.stringify({ generatedAt: new Date().toISOString(), key, label, stored, restored, verified: manifest ? manifest.files.length : 0, mismatches }, null, 2)}\n`, 'utf8');
          } catch { /* artifacts dir unwritable — the check result still reports */ }

          if (mismatches > 0) {
            return { check: id, status: 'fail', severity: 'error', summary: `${mismatches} corrupted/missing cache entr(ies) under key ${key} — delete the prebuilt-cache directory to rebuild`, details: details.slice(0, 40) };
          }
          if (nodeFiles.length === 0 && previous === null) {
            return { check: id, status: 'skip', severity: 'error', summary: 'no .node binaries in the project and no cache hit — nothing to cache yet', details };
          }
          return { check: id, status: 'pass', severity: 'error', summary: `cache key ${key}: stored ${stored}, restored ${restored}, verified ${manifest ? manifest.files.length : 0} entr(ies) with clean hashes`, details: details.slice(0, 40) };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
