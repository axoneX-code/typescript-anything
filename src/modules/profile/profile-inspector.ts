import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Session } from 'node:inspector';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * profile-inspector — `ta inspect` is an in-process node:inspector session
 * wrapper: it relays inspector notifications (filterable with --relay), can
 * post any inspector method (--method/--param), capture a V8 CPU profile
 * with guaranteed start/stop, read heap usage, and stream a full heap
 * snapshot to .ta/heap/ for the heap summary reporter.
 */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

/** Untyped session.post: accepts any inspector method string with optional params. */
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

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${what} timed out after ${ms}ms`)), Math.max(50, ms));
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

const inspectCommand: CommandSpec = {
  name: 'inspect',
  summary: 'Drive an in-process node:inspector session: relay notifications, post any method, capture a CPU profile, read heap usage, or take a full heap snapshot.',
  usage: 'ta inspect [--method <inspectorMethod> [--param <json>]] [--profile] [--heap] [--snapshot] [--relay <methodPrefix>] [--duration 500]',
  description:
    'One session per run, disconnected in a finally block. --profile enables Profiler, starts, waits --duration, and always stops; the raw .cpuprofile lands in .ta/prof/inspect.cpuprofile (feed it to `ta prof`). --snapshot streams HeapProfiler.addHeapSnapshotChunk events into .ta/heap/inspect.heapsnapshot for the heap summary reporter. A session log lands in .ta/profile-inspect.json.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const session = new Session();
    const relayPrefix = typeof args.flags.relay === 'string' ? args.flags.relay : '';
    const relayed: Array<{ method: string; ts: number }> = [];
    const chunks: string[] = [];
    let out: Record<string, unknown> = { generatedAt: new Date().toISOString() };
    try {
      session.connect();
      session.on('inspectorNotification', (message: { method?: string }) => {
        const method = typeof message.method === 'string' ? message.method : '(unknown)';
        if (relayPrefix === '' || method.startsWith(relayPrefix)) relayed.push({ method, ts: Date.now() });
      });
      session.on('HeapProfiler.addHeapSnapshotChunk', (m: { params?: { chunk?: string } }) => {
        if (typeof m.params?.chunk === 'string') chunks.push(m.params.chunk);
      });
      const durationMs = Math.min(10_000, Math.max(50, Math.floor(Number(args.flags.duration) || 500)));
      const method = typeof args.flags.method === 'string' ? args.flags.method : '';
      if (method !== '') {
        let params: unknown;
        const paramFlag = typeof args.flags.param === 'string' ? args.flags.param : '';
        if (paramFlag !== '') {
          try {
            params = JSON.parse(paramFlag);
          } catch (e) {
            ctx.log.error(`inspect: --param is not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
            return 2;
          }
        }
        const result = await withTimeout(postAny(session, method, params), Math.max(durationMs, 5000), `inspector post ${method}`);
        const text = JSON.stringify(result) ?? 'null';
        ctx.log.info(`inspect: ${method} -> ${text.length > 2000 ? `${text.slice(0, 2000)}...` : text}`);
        out = { ...out, mode: 'post', method, param: params ?? null, result };
      } else if (args.flags.profile === true) {
        let started = false;
        let stopRes: unknown;
        try {
          await postAny(session, 'Profiler.enable');
          await postAny(session, 'Profiler.setSamplingInterval', { interval: 1000 });
          await postAny(session, 'Profiler.start');
          started = true;
          await sleep(durationMs);
        } finally {
          if (started) stopRes = await withTimeout(postAny(session, 'Profiler.stop'), 5000, 'Profiler.stop');
        }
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
        const totalHits = hits.reduce((acc, r) => acc + r.h, 0);
        const profDir = path.join(ctx.config.artifactsDir, 'prof');
        await fsp.mkdir(profDir, { recursive: true });
        const profPath = path.join(profDir, 'inspect.cpuprofile');
        await fsp.writeFile(profPath, JSON.stringify(prof), 'utf8');
        ctx.log.table(hits.map((r, i) => ({ rank: i + 1, function: r.fn, hits: r.h })));
        ctx.log.info(`inspect: profile stopped — ${samples.length} samples, ${totalHits} hits in top 8 -> ${profPath} (run \`ta prof --file ${path.relative(ctx.config.root, profPath)}\`)`);
        out = { ...out, mode: 'profile', durationMs, profileFile: path.relative(ctx.config.root, profPath), samples: samples.length, top: hits, totalTopHits: totalHits };
      } else if (args.flags.snapshot === true) {
        await withTimeout(postAny(session, 'HeapProfiler.takeHeapSnapshot', { reportProgress: false }), Math.max(durationMs, 60_000), 'HeapProfiler.takeHeapSnapshot');
        const text = chunks.join('');
        const heapDir = path.join(ctx.config.artifactsDir, 'heap');
        await fsp.mkdir(heapDir, { recursive: true });
        const snapPath = path.join(heapDir, 'inspect.heapsnapshot');
        await fsp.writeFile(snapPath, text, 'utf8');
        ctx.log.info(`inspect: heap snapshot written — ${chunks.length} chunks, ${mb(text.length)}MB -> ${snapPath} (ta report renders the heap summary)`);
        out = { ...out, mode: 'snapshot', snapshotFile: path.relative(ctx.config.root, snapPath), chunks: chunks.length, bytes: text.length };
      } else {
        const usageRes: unknown = await postAny(session, 'Runtime.getHeapUsage');
        const usage: Record<string, unknown> = isObj(usageRes) ? usageRes : {};
        const used = num(usage.usedSize);
        const total = num(usage.totalSize);
        ctx.log.table([{ 'used(MB)': mb(used), 'total(MB)': mb(total), 'pct': total > 0 ? Math.round((used / total) * 100) : 0 }]);
        ctx.log.info(`inspect: Runtime.getHeapUsage — ${mb(used)}MB used of ${mb(total)}MB (${relayed.length} notifications relayed)`);
        out = { ...out, mode: 'heap', usedBytes: used, totalBytes: total, relayedCount: relayed.length };
      }
      return 0;
    } catch (err) {
      ctx.log.error(`inspect: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    } finally {
      try {
        session.disconnect();
      } catch {
        /* session already down */
      }
      try {
        out = { ...out, relayed: relayed.slice(0, 200), relayedTotal: relayed.length, relayPrefix };
        const outPath = path.join(ctx.config.artifactsDir, 'profile-inspect.json');
        await fsp.mkdir(path.dirname(outPath), { recursive: true });
        await fsp.writeFile(outPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
      } catch {
        /* artifact write is best effort */
      }
    }
  },
};

const m: Module = {
  id: 'profile-inspector',
  name: 'Inspector Session',
  category: 'profile',
  description: 'Wraps a node:inspector session as `ta inspect`: relays notifications, posts arbitrary inspector methods, captures CPU profiles with guaranteed stop, and streams heap usage or a full heap snapshot into .ta/.',
  keywords: ['inspector', 'cdp', 'session', 'heap', 'profiler'],
  features: [
    { id: 'profile-inspector:session', name: 'Session wrapper', description: 'Opens one in-process Session per run (connect/disconnect in finally) and writes a session log with timestamps to .ta/profile-inspect.json.', kind: 'command' },
    { id: 'profile-inspector:start-stop', name: 'Profile start/stop', description: '--profile enables Profiler, sets a 1ms sampling interval, starts, waits --duration, and stops in a finally block so the profile is captured even on failure; the raw file lands in .ta/prof/inspect.cpuprofile.', kind: 'command' },
    { id: 'profile-inspector:heap', name: 'Heap read', description: 'Default mode reads Runtime.getHeapUsage (used/total MB); --snapshot instead streams a full HeapProfiler snapshot to .ta/heap/inspect.heapsnapshot for the heap summary reporter.', kind: 'command' },
    { id: 'profile-inspector:relay', name: 'Notification relay', description: 'Subscribes to inspectorNotification, filters by --relay prefix (empty = all), logs up to 200 relayed events into the session log, and reports the relayed count.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(inspectCommand);
  },
};

export default m;
