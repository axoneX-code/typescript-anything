import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Session } from 'node:inspector';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * profile-sampling-loop — `ta sample` is an in-process sampling harness: it
 * opens an inspector session, sets the sampling interval, starts the V8 CPU
 * profiler, dynamically imports the entry module under a time budget, and
 * stops the profiler in a finally block so a runaway entry can never leave
 * the profiler running. The stopped profile lands raw in
 * .ta/prof/sample.cpuprofile and a summary in .ta/profile-sample.json.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const r2 = (v: number): number => Math.round(v * 100) / 100;

function postAny(s: Session, method: string, params?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const cb = (err: Error | null, res?: unknown): void => (err ? reject(err) : resolve(res));
    try {
      // bind keeps the receiver on the real Session: #connection is a private field
      const call = (s.post as unknown as (...a: unknown[]) => void).bind(s);
      if (params === undefined) call(method, cb);
      else call(method, params, cb);
    } catch (e) {
      reject(e);
    }
  });
}

/** Loop-keeping resources an entry module may leave behind (timers, sockets, children). */
function loopKeepers(): string[] {
  const names = ['Timeout', 'TCPSocket', 'TCPServer', 'ChildProcess', 'UDP'];
  try {
    const p = process as unknown as { getActiveResourcesInfo?: () => string[] };
    const all = typeof p.getActiveResourcesInfo === 'function' ? p.getActiveResourcesInfo() : [];
    return all.filter((r) => names.includes(r));
  } catch {
    return [];
  }
}

const sampleCommand: CommandSpec = {
  name: 'sample',
  summary: 'Run a module under an in-process sampling loop (inspector Profiler) with a time budget and a guaranteed stop; writes .ta/prof/sample.cpuprofile.',
  usage: 'ta sample --entry <file.js> [--interval 500] [--budget 2000]',
  description:
    'Profiler.setSamplingInterval honors --interval (microseconds); --budget caps how long the harness waits for the entry to settle before stopping anyway (safe stop in a finally block). The stopped profile is written raw for `ta prof --file .ta/prof/sample.cpuprofile`, and a harness summary lands in .ta/profile-sample.json with top frames and distinct stack count.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const entry = typeof args.flags.entry === 'string' && args.flags.entry.length > 0 ? args.flags.entry : '';
    if (entry === '') {
      ctx.log.error('sample requires --entry <file.js> (an ESM module to import under the sampling loop)');
      return 2;
    }
    const entryAbs = path.isAbsolute(entry) ? entry : path.join(ctx.config.root, entry);
    try {
      const st = await fsp.stat(entryAbs);
      if (!st.isFile()) throw new Error('not a file');
    } catch (e) {
      ctx.log.error(`sample: cannot stat entry ${entry}: ${e instanceof Error ? e.message : String(e)}`);
      return 2;
    }
    const intervalUs = Math.max(50, Math.floor(Number(args.flags.interval) || 500));
    const budgetMs = Math.min(60_000, Math.max(100, Math.floor(Number(args.flags.budget) || 2000)));
    const session = new Session();
    let stopRes: unknown = null;
    let settled = false;
    let importErr: unknown = null;
    try {
      session.connect();
      await postAny(session, 'Profiler.enable');
      await postAny(session, 'Profiler.setSamplingInterval', { interval: intervalUs });
      await postAny(session, 'Profiler.start');
      let budgetTimer: ReturnType<typeof setTimeout> | undefined;
      const budgetP = new Promise<void>((r) => { budgetTimer = setTimeout(r, budgetMs); });
      const work = import(entryAbs).then(
        () => { settled = true; },
        (e) => { settled = true; importErr = e; },
      );
      await Promise.race([work, budgetP]); // budget: give up waiting, stop sampling
      if (budgetTimer !== undefined) clearTimeout(budgetTimer); // never leak our own timer into loopKeepers
      stopRes = await postAny(session, 'Profiler.stop');
    } finally {
      try {
        session.disconnect();
      } catch {
        /* session already down */
      }
    }
    try {
      const prof = isObj(stopRes) && isObj(stopRes.profile) ? stopRes.profile : {};
      const nodesRaw: unknown = (prof as { nodes?: unknown }).nodes;
      const samplesRaw: unknown = (prof as { samples?: unknown }).samples;
      const nodes = Array.isArray(nodesRaw) ? nodesRaw : [];
      const samples = Array.isArray(samplesRaw) ? samplesRaw : [];
      const hits = nodes
        .filter((n): n is Record<string, unknown> => isObj(n))
        .map((n) => ({ fn: isObj(n.callFrame) && typeof n.callFrame.functionName === 'string' && n.callFrame.functionName ? n.callFrame.functionName : '(anonymous)', h: num(n.hitCount) }))
        .filter((r) => r.h > 0)
        .sort((a, b) => b.h - a.h)
        .slice(0, 8);
      const startedAt = Date.now();
      const profDir = path.join(ctx.config.artifactsDir, 'prof');
      await fsp.mkdir(profDir, { recursive: true });
      const profPath = path.join(profDir, 'sample.cpuprofile');
      await fsp.writeFile(profPath, JSON.stringify(prof), 'utf8');
      const distinctStacks = new Set(samples.map((s) => String(s))).size;
      const doc = {
        generatedAt: new Date().toISOString(),
        entry,
        intervalUs,
        budgetMs,
        settled,
        sampleCount: samples.length,
        distinctStacks,
        top: hits,
        profileFile: path.relative(ctx.config.root, profPath),
      };
      const outPath = path.join(ctx.config.artifactsDir, 'profile-sample.json');
      await fsp.writeFile(outPath, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      ctx.log.table(hits.map((r, i) => ({ rank: i + 1, function: r.fn, hits: r.h })));
      ctx.log.info(`sample: ${samples.length} samples, ${distinctStacks} distinct stacks (${r2(Date.now() - startedAt)}ms harness) -> ${outPath}`);
      ctx.log.info(`sample: raw profile at ${profPath} — run \`ta prof --file ${path.relative(ctx.config.root, profPath)}\` for the full rollup`);
      if (importErr !== null) {
        ctx.log.error(`sample: entry threw during load: ${importErr instanceof Error ? importErr.message : String(importErr)}`);
        return 1;
      }
      // loop-keeping handles left behind by the entry would hang the CLI after a clean settle
      const alive = loopKeepers();
      if (!settled || alive.length > 0) {
        ctx.log.warn(
          !settled
            ? `sample: budget of ${budgetMs}ms reached — sampling stopped safely while the entry was still running`
            : `sample: entry settled but left ${alive.length} loop-keeping handle(s) (${alive.join(', ')})`,
        );
        process.exit(0); // documented escape: artifacts are already written and awaited
      }
      return 0;
    } catch (err) {
      ctx.log.error(`sample: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'profile-sampling-loop',
  name: 'Sampling Loop',
  category: 'profile',
  description: 'An in-process sampling profiler harness: imports an entry module under a V8 CPU sampling loop with interval control, a time budget, and a guaranteed profiler stop, writing the raw profile and a summary artifact.',
  keywords: ['sampling', 'profiler', 'harness', 'budget', 'inspector'],
  features: [
    { id: 'profile-sampling-loop:interval', name: 'Interval control', description: 'Profiler.setSamplingInterval honors --interval (microseconds, min 50us) and the value is recorded in .ta/profile-sample.json.', kind: 'command' },
    { id: 'profile-sampling-loop:stack-capture', name: 'Stack capture', description: 'Profiler.stop yields the captured sample stream: the harness reports sample count, distinct stack count, and the top 8 frames by hits, and writes the raw profile for `ta prof`.', kind: 'command' },
    { id: 'profile-sampling-loop:safe-stop', name: 'Safe stop', description: 'The profiler is stopped in a finally block (and the session disconnected) even when the entry throws during load, so the sampler never keeps running.', kind: 'command' },
    { id: 'profile-sampling-loop:budget', name: 'Time budget', description: '--budget (default 2000ms) caps how long the harness waits for the entry to settle; on timeout or when the entry leaves loop-keeping handles, it stops sampling, writes artifacts, and exits explicitly.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(sampleCommand);
  },
};

export default m;
