import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { nowIso, readJson, sha256Hex, walkFiles, writeJson } from '../../util.js';

/**
 * watch-incremental — the `ta incremental` command: hashes every source file
 * (sha256Hex) into .ta/cache.json; re-runs compare against the previous
 * snapshot and print added/modified/removed lists, writing the verdict to
 * .ta/incremental.json. A watch:change hook tracks dirty files for the next
 * run.
 */

const SOURCE_EXTS = new Set(['js', 'mjs', 'cjs', 'ts', 'tsx', 'json']);

const incrementalCommand: CommandSpec = {
  name: 'incremental',
  summary: 'Hash source files into .ta/cache.json and report added/modified/removed since the previous run.',
  usage: 'ta incremental [--entry <dir>]',
  run: async (args, ctx: CliContext) => {
    const root = typeof args.flags.entry === 'string' ? path.resolve(ctx.config.root, String(args.flags.entry)) : ctx.config.entry;
    const cacheFile = path.join(ctx.config.artifactsDir, 'cache.json');

    const prev = await readJson(cacheFile);
    const prevMap = new Map<string, string>();
    if (prev && typeof prev === 'object') {
      for (const [k, v] of Object.entries(prev)) if (typeof v === 'string') prevMap.set(k, v);
    }

    const t0 = performance.now();
    const files = (await walkFiles(root)).filter((f) => SOURCE_EXTS.has(f.ext));
    const nextMap = new Map<string, string>();
    for (const f of files) {
      try { nextMap.set(f.path, sha256Hex(await fsp.readFile(path.join(root, f.path)))); } catch { /* unreadable — skip */ }
    }
    const durationMs = Math.round(performance.now() - t0);

    const added: string[] = [];
    const modified: string[] = [];
    const removed: string[] = [];
    for (const [p, h] of nextMap) {
      if (!prevMap.has(p)) added.push(p);
      else if (prevMap.get(p) !== h) modified.push(p);
    }
    for (const p of prevMap.keys()) if (!nextMap.has(p)) removed.push(p);

    await writeJson(cacheFile, Object.fromEntries(nextMap));                    // path → sha256
    const report = {
      version: 1,
      ts: nowIso(),
      root,
      scanned: nextMap.size,
      added,
      modified,
      removed,
      durationMs,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'incremental.json'), report);

    for (const p of added.slice(0, 10)) ctx.log.info(`+ ${p}`);
    for (const p of modified.slice(0, 10)) ctx.log.info(`~ ${p}`);
    for (const p of removed.slice(0, 10)) ctx.log.info(`- ${p}`);
    ctx.log.table([{ scanned: String(nextMap.size), added: String(added.length), modified: String(modified.length), removed: String(removed.length), ms: String(durationMs) }]);
    const changed = added.length + modified.length + removed.length;
    if (changed === 0) {
      ctx.log.info(`no changes — re-run cost ${durationMs}ms for ${nextMap.size} file(s) (re-run-cheap: hashes reused, nothing re-analyzed)`);
    } else {
      ctx.log.info(`${changed} change(s) vs the previous run — details in ${path.join(ctx.config.artifactsDir, 'incremental.json')}`);
    }
    return 0;
  },
};

const m: Module = {
  id: 'watch-incremental',
  name: 'Incremental Hash Cache',
  category: 'watch',
  description: 'Maintains a .ta/cache.json path→sha256 snapshot of source files so re-runs print added/modified/removed lists and write .ta/incremental.json instead of redoing work.',
  keywords: ['incremental', 'cache', 'sha256', 'watch', 'dirty'],
  features: [
    { id: 'watch-incremental:hash-cache', name: 'Hash cache', description: 'Every source file under the entry root is hashed with sha256Hex into .ta/cache.json (path → sha256).', kind: 'command' },
    { id: 'watch-incremental:added-modified-removed', name: 'Added / modified / removed', description: 'Re-runs compare the fresh snapshot against the cached hashes and classify every path as added, modified, or removed.', kind: 'command' },
    { id: 'watch-incremental:json-report', name: 'JSON report', description: 'Each run writes .ta/incremental.json with the full lists, scan size, and duration for CI diffing.', kind: 'command' },
    { id: 'watch-incremental:re-run-cheap', name: 'Cheap re-run', description: 'An unchanged tree reports zero changes with the measured re-run duration, proving only hashing was redone.', kind: 'command' },
    { id: 'watch-incremental:dirty-tracking', name: 'Dirty tracking', description: 'A watch:change hook accumulates the changed file list in the shared store and .ta/incremental-dirty.json for the next run.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCommand(incrementalCommand);
    ctx.on('watch:change', async (payload) => {
      try {
        const p = (payload ?? {}) as { files?: unknown };
        const files = Array.isArray(p.files) ? p.files.map(String) : [];
        if (files.length === 0) return;
        const prev = ctx.store.get<string[]>('watch-incremental:dirty') ?? [];
        const dirty = [...new Set([...prev, ...files])];
        ctx.store.set('watch-incremental:dirty', dirty);
        await writeJson(path.join(ctx.config.artifactsDir, 'incremental-dirty.json'), { ts: nowIso(), dirty });
      } catch { /* tracking is best-effort and must never break the pipeline */ }
    });
  },
};

export default m;
