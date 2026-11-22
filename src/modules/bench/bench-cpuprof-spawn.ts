import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { spawnAsync, readJson, writeJson, nowIso } from '../../util.js';

type ProfNode = {
  id: number;
  callFrame?: { functionName?: string; url?: string };
  hitCount?: number;
  children?: number[];
};
type CpuProfile = { nodes?: ProfNode[]; startTime?: number; endTime?: number };

async function firstExisting(files: string[]): Promise<string | null> {
  for (const f of files) {
    try { await fsp.stat(f); return f; } catch { /* keep looking */ }
  }
  return null;
}

const benchCpuprofCommand: CommandSpec = {
  name: 'bench-cpuprof',
  summary: 'Spawns `node --cpu-prof` over an entry file and ranks the top self-time functions from the .cpuprofile.',
  usage: 'ta bench-cpuprof --entry <file.js> [--interval 1000]',
  run: async (args, ctx: CliContext) => {
    const entry = typeof args.flags.entry === 'string' ? String(args.flags.entry) : null;
    if (!entry) {
      ctx.log.error('bench-cpuprof requires --entry <file> (the JS module to profile)');
      return 2;
    }
    const profDir = path.join(ctx.config.artifactsDir, 'prof');
    await fsp.mkdir(profDir, { recursive: true });
    const profName = 'bench.cpuprofile';
    const entryAbs = path.resolve(ctx.config.root, entry);
    const timeoutMs = Math.max(120_000, ctx.config.bench.timeoutMs || 0);
    const res = await spawnAsync(process.execPath, [
      '--cpu-prof',
      `--cpu-prof-dir=${profDir}`,
      `--cpu-prof-name=${profName}`,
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
      path.join(profDir, `${profName}.cpuprofile`),
    ]);
    if (!profFile) {
      ctx.log.error(`no profile written to ${profDir} (expected ${profName})`);
      return 1;
    }
    const prof = (await readJson(profFile)) as CpuProfile | null;
    const nodes = prof?.nodes ?? [];
    const totalHits = nodes.reduce((acc, n) => acc + (n.hitCount ?? 0), 0);
    const intervalUs = Math.max(100, Math.floor(Number(args.flags.interval) || 1000));
    if (!totalHits) ctx.log.warn('profile contains zero samples — the entry finished before the first sampling tick');
    const ranked = nodes
      .filter((n) => (n.hitCount ?? 0) > 0)
      .sort((x, y) => (y.hitCount ?? 0) - (x.hitCount ?? 0))
      .slice(0, 10)
      .map((n, i) => ({
        rank: i + 1,
        function: n.callFrame?.functionName || '(anonymous)',
        hits: n.hitCount ?? 0,
        selfPct: totalHits > 0 ? Math.round(((n.hitCount ?? 0) / totalHits) * 1000) / 10 : 0,
        selfMs: Math.round((((n.hitCount ?? 0) * intervalUs) / 1000) * 100) / 100,
        url: n.callFrame?.url ?? '',
      }));
    ctx.log.table(ranked.map((r) => ({
      rank: r.rank, function: r.function, hits: r.hits, 'self%': r.selfPct, 'self(ms)': r.selfMs,
    })));
    const wallMs = Math.max(0, ((prof?.endTime ?? 0) - (prof?.startTime ?? 0)) / 1000);
    const out = {
      generatedAt: nowIso(),
      entry,
      profFile: path.relative(ctx.config.root, profFile),
      exitCode: res.code,
      spawnDurationMs: Math.round(res.durationMs),
      wallMs: Math.round(wallMs * 100) / 100,
      intervalUs,
      totalHits,
      top: ranked,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-cpuprof.json'), out);
    ctx.log.info(`bench-cpuprof.json written — top ${ranked.length} functions by hit count (${totalHits} samples, ~${intervalUs}us sampling interval)`);
    return 0;
  },
};

const m: Module = {
  id: 'bench-cpuprof-spawn',
  name: 'Bench CPU Profile Spawn',
  category: 'bench',
  description: 'Runs an entry file under `node --cpu-prof` and ranks the hottest functions by self time from the generated .cpuprofile.',
  keywords: ['bench', 'cpu', 'profile', 'cpuprofile', 'v8', 'self-time'],
  features: [
    { id: 'bench-cpuprof-spawn:cpu-prof-spawn', name: 'CPU-prof spawn', description: 'Spawns `node --cpu-prof --cpu-prof-dir .ta/prof --cpu-prof-name bench.cpuprofile <entry>` with a bench-derived timeout.', kind: 'command' },
    { id: 'bench-cpuprof-spawn:hitcount-rank', name: 'Hit-count ranking', description: 'Ranks profile nodes by hitCount (the V8 sampling proxy for self time), normalized to a percentage of total hits.', kind: 'utility' },
    { id: 'bench-cpuprof-spawn:top-self-time', name: 'Top self-time table', description: 'Prints the top 10 functions with hits, self%, and approximate self milliseconds derived from the sampling interval.', kind: 'command' },
    { id: 'bench-cpuprof-spawn:prof-parse', name: 'Profile parsing', description: 'Parses the .cpuprofile JSON (nodes, startTime/endTime) directly from .ta/prof and persists a summary to bench-cpuprof.json.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(benchCpuprofCommand);
  },
};

export default m;
