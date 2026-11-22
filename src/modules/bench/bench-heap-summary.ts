import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { spawnAsync, readJson, writeJson, nowIso, humanBytes } from '../../util.js';

type HeapNode = {
  id: number;
  callFrame?: { functionName?: string; url?: string };
  selfSize?: number;
  children?: HeapNode[];
};
type HeapProfile = { head?: HeapNode; samples?: unknown[] };
type Flat = { fn: string; selfSize: number; subtree: number; depth: number };

async function firstExisting(files: string[]): Promise<string | null> {
  for (const f of files) {
    try { await fsp.stat(f); return f; } catch { /* keep looking */ }
  }
  return null;
}

/** Depth-first flattening of the heapprofile tree; returns each node's subtree total. */
function collect(node: HeapNode | undefined, depth: number, out: Flat[]): number {
  if (!node) return 0;
  const childSum = (node.children ?? []).reduce((acc, c) => acc + collect(c, depth + 1, out), 0);
  const self = node.selfSize ?? 0;
  out.push({ fn: node.callFrame?.functionName || '(anonymous)', selfSize: self, subtree: self + childSum, depth });
  return self + childSum;
}

const benchHeapCommand: CommandSpec = {
  name: 'bench-heap',
  summary: 'Spawns `node --heap-prof` over an entry file and ranks the top allocation sites by selfSize from the .heapprofile.',
  usage: 'ta bench-heap --entry <file.js>',
  run: async (args, ctx: CliContext) => {
    const entry = typeof args.flags.entry === 'string' ? String(args.flags.entry) : null;
    if (!entry) {
      ctx.log.error('bench-heap requires --entry <file> (the JS module to profile)');
      return 2;
    }
    const profDir = path.join(ctx.config.artifactsDir, 'prof');
    await fsp.mkdir(profDir, { recursive: true });
    const profName = 'bench.heapprofile';
    const entryAbs = path.resolve(ctx.config.root, entry);
    const timeoutMs = Math.max(120_000, ctx.config.bench.timeoutMs || 0);
    const res = await spawnAsync(process.execPath, [
      '--heap-prof',
      `--heap-prof-dir=${profDir}`,
      `--heap-prof-name=${profName}`,
      entryAbs,
    ], { cwd: ctx.config.root, timeoutMs });
    if (res.code !== 0) {
      ctx.log.error(
        `profiled process exited ${res.code}${res.timedOut ? ' (timed out)' : ''}${res.stderr ? `: ${res.stderr.trim().slice(0, 400)}` : ''}`,
      );
      return 1;
    }
    const profFile = await firstExisting([
      path.join(profDir, profName),
      path.join(profDir, `${profName}.heapprofile`),
    ]);
    if (!profFile) {
      ctx.log.error(`no heap profile written to ${profDir} (expected ${profName})`);
      return 1;
    }
    const prof = (await readJson(profFile)) as HeapProfile | null;
    const flat: Flat[] = [];
    const totalBytes = collect(prof?.head, 0, flat);
    if (!totalBytes) ctx.log.warn('heap profile records zero allocated bytes — the entry allocated nothing tracked by the sampling profiler');
    const ranked = flat
      .filter((n) => n.selfSize > 0)
      .sort((x, y) => y.selfSize - x.selfSize)
      .slice(0, 10)
      .map((n, i) => ({
        rank: i + 1,
        function: n.fn,
        selfSize: n.selfSize,
        self: humanBytes(n.selfSize),
        subtree: humanBytes(n.subtree),
      }));
    ctx.log.table(ranked.map((r) => ({
      rank: r.rank, function: r.function, self: r.self, 'subtree(~retained)': r.subtree,
    })));
    const out = {
      generatedAt: nowIso(),
      entry,
      profFile: path.relative(ctx.config.root, profFile),
      exitCode: res.code,
      spawnDurationMs: Math.round(res.durationMs),
      totalAllocated: totalBytes,
      totalAllocatedHuman: humanBytes(totalBytes),
      top: ranked,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-heap.json'), out);
    ctx.log.info(`bench-heap.json written — ${humanBytes(totalBytes)} tracked, top ${ranked.length} sites by selfSize`);
    return 0;
  },
};

const m: Module = {
  id: 'bench-heap-summary',
  name: 'Bench Heap Summary',
  category: 'bench',
  description: 'Runs an entry under `node --heap-prof` and ranks allocation sites by selfSize with subtree (retained-approximation) totals.',
  keywords: ['bench', 'heap', 'allocation', 'heapprofile', 'memory', 'profile'],
  features: [
    { id: 'bench-heap-summary:heap-prof-spawn', name: 'Heap-prof spawn', description: 'Spawns `node --heap-prof --heap-prof-dir .ta/prof --heap-prof-name bench.heapprofile <entry>` with a bench-derived timeout.', kind: 'command' },
    { id: 'bench-heap-summary:selfsize-rank', name: 'SelfSize ranking', description: 'Flattens the heapprofile tree and ranks the top 10 sites by selfSize with human-readable byte sizes.', kind: 'utility' },
    { id: 'bench-heap-summary:retained-report', name: 'Retained report', description: 'Reports each top site subtree total (self + descendants) as an approximation of retained allocation weight.', kind: 'report' },
    { id: 'bench-heap-summary:prof-dir', name: 'Profile dir', description: 'All profiles live under .ta/prof (created on demand) next to the bench artifacts.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(benchHeapCommand);
  },
};

export default m;
