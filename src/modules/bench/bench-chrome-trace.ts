import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

type Side = { name: string; passMs: number[] };

type TraceEvent = {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  ts: number;
  dur?: number;
  cat?: string;
  args?: Record<string, unknown>;
};

const benchTraceCommand: CommandSpec = {
  name: 'bench-trace',
  summary: 'Converts bench.json pass timing into a Chrome DevTools importable trace-events JSON (.ta/trace.json).',
  usage: 'ta bench-trace',
  run: async (_args, ctx: CliContext) => {
    const raw = await readJson(path.join(ctx.config.artifactsDir, 'bench.json'));
    const sides = [raw?.original, raw?.ported] as Array<Side | undefined>;
    if (!raw || !sides[0]?.passMs?.length || !sides[1]?.passMs?.length) {
      ctx.log.error('no bench.json pass timing — run `ta bench` first');
      return 2;
    }
    const events: TraceEvent[] = [
      { name: 'process_name', ph: 'M', pid: 1, tid: 0, ts: 0, args: { name: 'typescript-anything bench' } },
    ];
    let sliceCount = 0;
    let totalUs = 0;
    sides.forEach((side, idx) => {
      if (!side) return;
      const tid = idx + 1;
      const label = side.name || `side-${idx}`;
      events.push({ name: 'thread_name', ph: 'M', pid: 1, tid, ts: 0, args: { name: label } });
      let t = 0; // microseconds on the shared timeline
      (side.passMs ?? []).forEach((ms, passIdx) => {
        const dur = Math.round(ms * 1000);
        events.push({
          cat: 'benchmark',
          name: `${label} pass ${passIdx}`,
          ph: 'X',
          pid: 1,
          tid,
          ts: Math.round(t),
          dur,
          args: { pass: passIdx, ms },
        });
        t += dur;
        sliceCount++;
        if (t > totalUs) totalUs = t;
      });
    });
    const trace = {
      traceEvents: events,
      displayTimeUnit: 'ms',
      metadata: {
        generatedAt: nowIso(),
        source: 'bench.json',
        command: 'ta bench-trace',
      },
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'trace.json'), trace);
    ctx.log.info(
      `trace.json written — ${events.length} events (${sliceCount} 'X' complete slices, thread metadata per implementation)`,
    );
    ctx.log.info(`timeline span: ${(totalUs / 1000).toFixed(2)}ms of per-pass work per implementation thread`);
    ctx.log.info('import: Chrome DevTools > Performance > "Load profile" (recorded trace), or drop it into ui.perfetto.dev');
    return 0;
  },
};

const m: Module = {
  id: 'bench-chrome-trace',
  name: 'Bench Chrome Trace',
  category: 'bench',
  description: 'Converts bench.json pass timings into a Chrome DevTools importable trace-events file with one thread per implementation.',
  keywords: ['bench', 'trace', 'chrome', 'devtools', 'flamegraph', 'profiling'],
  features: [
    { id: 'bench-chrome-trace:trace-events-format', name: 'Trace-events format', description: 'Writes { traceEvents: [...] } to .ta/trace.json — the JSON shape Chrome DevTools and Perfetto import.', kind: 'command' },
    { id: 'bench-chrome-trace:ph-x-events', name: 'Complete X events', description: 'Each benchmark pass becomes a ph:"X" complete slice with cat:"benchmark", pid 1, and a per-implementation tid.', kind: 'command' },
    { id: 'bench-chrome-trace:microsecond-ts', name: 'Microsecond timestamps', description: 'ts and dur are emitted in microseconds (passMs x 1000) with a shared cumulative timeline per thread.', kind: 'utility' },
    { id: 'bench-chrome-trace:devtools-importable', name: 'DevTools importable', description: 'Process/thread-name metadata plus displayTimeUnit make the file directly loadable via DevTools Performance "Load profile" or ui.perfetto.dev.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(benchTraceCommand);
  },
};

export default m;
