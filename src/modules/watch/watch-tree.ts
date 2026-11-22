import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * watch-tree — recursive project-tree audit + debounced watch batches.
 * `watch-tree:audit` walks the project recursively (bounded by caps),
 * honoring the ignore set, and classifies every file; the watch:change
 * handler debounce-batches changed paths and classifies them into the
 * shared store and .ta/watch-tree-batch.json.
 */

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.ta', '.cache', 'out']);
const MAX_DEPTH = 12;
const MAX_ENTRIES = 5000;
const DEBOUNCE_MS = 200;

type FileClass = 'source' | 'config' | 'docs' | 'other';

function classify(rel: string): FileClass {
  if (/\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/.test(rel)) return 'source';
  if (/\.(?:json|ya?ml|toml)$/.test(rel)) return 'config';
  if (/\.(?:md|mdx|txt)$/.test(rel)) return 'docs';
  return 'other';
}

interface TreeStats { files: number; dirs: number; skippedDirs: number; classes: Record<FileClass, number>; capped: boolean; maxDepthHit: number }

async function walkTree(root: string): Promise<TreeStats> {
  const stats: TreeStats = { files: 0, dirs: 0, skippedDirs: 0, classes: { source: 0, config: 0, docs: 0, other: 0 }, capped: false, maxDepthHit: 0 };
  const queue: Array<{ dir: string; rel: string; depth: number }> = [{ dir: root, rel: '', depth: 0 }];
  let entries = 0;
  while (queue.length > 0) {
    const { dir, rel, depth } = queue.shift()!;
    if (depth >= MAX_DEPTH) { stats.maxDepthHit = Math.max(stats.maxDepthHit, depth); continue; }
    let dirents;
    try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (++entries > MAX_ENTRIES) { stats.capped = true; continue; }
      const childRel = rel === '' ? d.name : `${rel}/${d.name}`;
      if (d.isDirectory()) {
        if (IGNORED_DIRS.has(d.name)) { stats.skippedDirs++; continue; }
        stats.dirs++;
        queue.push({ dir: path.join(dir, d.name), rel: childRel, depth: depth + 1 });
      } else if (d.isFile()) {
        stats.files++;
        stats.classes[classify(childRel)]++;
      }
    }
  }
  return stats;
}

const treeAuditCheck: GateCheck = {
  id: 'watch-tree:audit',
  name: 'Recursive tree audit',
  severity: 'warn',
  description: 'Recursively audits the project tree with a bounded walk: file/dir counts, per-class classification, ignore effectiveness, and cap reports.',
  run: async (gctx: GateContext): Promise<CheckResult> => {
    const id = 'watch-tree:audit';
    try {
      const stats = await walkTree(gctx.projectRoot);
      const details = [
        `files: ${stats.files} (source ${stats.classes.source}, config ${stats.classes.config}, docs ${stats.classes.docs}, other ${stats.classes.other})`,
        `dirs: ${stats.dirs} traversed, ${stats.skippedDirs} ignored (${[...IGNORED_DIRS].join(', ')})`,
        `caps: depth ${MAX_DEPTH}, entries ${MAX_ENTRIES}${stats.capped ? ' — ENTRY CAP HIT (results truncated)' : ''}`,
      ];
      if (stats.files === 0) return { check: id, status: 'skip', severity: 'warn', summary: 'empty project tree — nothing to audit', details };
      if (stats.capped) return { check: id, status: 'warn', severity: 'warn', summary: `tree audit capped at ${MAX_ENTRIES} entries — counts are partial`, details };
      return { check: id, status: 'pass', severity: 'warn', summary: `tree walked recursively: ${stats.files} files / ${stats.dirs} dirs (${stats.skippedDirs} ignored dirs skipped)`, details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'watch-tree',
  name: 'Recursive Watch Tree',
  category: 'watch',
  description: 'Audits the project tree recursively (bounded walk with ignore rules and file classification) via a gate check, and debounce-batches watch:change events into a classified dirty set for later pipeline stages.',
  keywords: ['watch', 'tree', 'recursive', 'debounce', 'classify', 'ignore'],
  features: [
    { id: 'watch-tree:recursive-walk', name: 'Recursive walk', description: 'Bounded breadth-first walk of the project root using readdir withFileTypes, capped at depth 12 and 5000 entries with an explicit truncation flag.', kind: 'check' },
    { id: 'watch-tree:ignore-rules', name: 'Ignore rules', description: 'node_modules, .git, dist, build, coverage, .ta, .cache and out directories are skipped; the audit reports how many dirs the ignore set removed.', kind: 'policy' },
    { id: 'watch-tree:classify', name: 'Classification', description: 'Every file is classified as source (ts/js family), config (json/yaml/toml), docs (md/txt) or other, and per-class counts land in the check details.', kind: 'analyzer' },
    { id: 'watch-tree:debounce-batch', name: 'Debounce batch', description: 'The watch:change handler collapses event bursts on a single 200ms trailing window (timer reset per event), classifies the batch, and persists it to the shared store and .ta/watch-tree-batch.json.', kind: 'hook' },
  ],
  register(ctx) {
    try { ctx.registerCheck(treeAuditCheck); } catch (err) { ctx.log.warn(`watch-tree: check registration failed: ${String(err)}`); }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pending = new Set<string>();
    try {
      ctx.on('watch:change', (payload) => {
        try {
          const p = (payload ?? {}) as { files?: unknown };
          const files = Array.isArray(p.files) ? p.files.map(String) : [];
          for (const f of files) pending.add(f);
          if (pending.size === 0) return;
          if (timer !== null) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            try {
              const batch = [...pending].map((f) => ({ file: f.replaceAll('\\', '/'), cls: classify(f) }));
              pending.clear();
              ctx.store.set('watch-tree:batch', batch);
              const outFile = path.join(ctx.config.artifactsDir, 'watch-tree-batch.json');
              void fsp.mkdir(path.dirname(outFile), { recursive: true })
                .then(() => fsp.writeFile(outFile, JSON.stringify({ ts: new Date().toISOString(), debounceMs: DEBOUNCE_MS, batch }, null, 2) + '\n', 'utf8'))
                .catch(() => undefined);
            } catch { /* persistence is best-effort and must never break the pipeline */ }
          }, DEBOUNCE_MS);
        } catch { /* handler errors are swallowed by design */ }
      });
    } catch (err) { ctx.log.warn(`watch-tree: event subscription failed: ${String(err)}`); }
  },
};

export { walkTree, classify, IGNORED_DIRS };
export default m;
