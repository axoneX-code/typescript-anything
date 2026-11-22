import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

type Side = { name: string; heapDelta: number; perOpMs?: number };
type BenchFile = { generatedAt?: string; unit?: string; cases?: number; samples?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

function toSide(v: unknown): Side | null {
  const s = v as { name?: unknown; heapDelta?: unknown; perOpMs?: unknown } | null;
  if (!s || typeof s.heapDelta !== 'number') return null;
  return {
    name: typeof s.name === 'string' ? s.name : '?',
    heapDelta: s.heapDelta,
    perOpMs: typeof s.perOpMs === 'number' ? s.perOpMs : undefined,
  };
}

const memoryReporter: ReporterSection = {
  id: 'bench-memory',
  title: 'Memory / heap deltas',
  order: 630,
  description: 'Heap deltas per implementation with an approximate bytes-per-op estimate and leak suspicion heuristics.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b) return '_No bench data — run `ta bench` to capture heap deltas._';
    const ops = Math.max(1, (bench?.samples ?? 0) * (bench?.cases ?? 0));
    const perOp = (s: Side): number => s.heapDelta / ops;
    const lines: string[] = [];
    lines.push('### Memory / heap deltas');
    lines.push('');
    lines.push('| impl | heap delta | ops measured | bytes/op (approx) |');
    lines.push('| --- | ---: | ---: | ---: |');
    lines.push(`| ${a.name} | ${a.heapDelta}B | ${ops} | ${Math.round(perOp(a))}B |`);
    lines.push(`| ${b.name} | ${b.heapDelta}B | ${ops} | ${Math.round(perOp(b))}B |`);
    lines.push('');
    if (b.heapDelta > 64 * 1024 * 1024) {
      lines.push(`- **leak suspect**: \`${b.name}\` retained ${b.heapDelta}B of heap across the run (>64MB).`);
    } else if (a.heapDelta > 1024 * 1024 && b.heapDelta > 3 * a.heapDelta) {
      lines.push(`- **leak suspect**: \`${b.name}\` heap delta is ${b.heapDelta}B vs ${a.heapDelta}B — more than 3x the original while exceeding 1MB.`);
    }
    lines.push('- approximation: bytes/op = heapDelta / (samples x cases); heapDelta measures *retained growth* between the two gc() calls, not total allocations.');
    lines.push('- gc caveat: without `--expose-gc` the collector may run mid-pass, so deltas can swing wildly — see `ta bench-gc`.');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'bench-memory-tracking',
  name: 'Bench Memory Tracking',
  category: 'bench',
  description: 'Persists heap-delta snapshots on every bench run and reports bytes-per-op estimates with honest GC caveats and leak suspicion.',
  keywords: ['bench', 'memory', 'heap', 'leak', 'gc'],
  features: [
    { id: 'bench-memory-tracking:heap-delta', name: 'Heap delta capture', description: 'A bench:after handler extracts heapDelta for both sides and writes bench-memory.json on every `ta bench` run.', kind: 'hook' },
    { id: 'bench-memory-tracking:per-op-approx', name: 'Per-op approximation', description: 'Divides each side heapDelta by the measured op count (samples x cases) to estimate bytes per operation.', kind: 'report' },
    { id: 'bench-memory-tracking:gc-caveat-note', name: 'GC caveat note', description: 'Every memory section states that retained-growth deltas and mid-pass GC make bytes/op an approximation, not an allocation count.', kind: 'report' },
    { id: 'bench-memory-tracking:leak-suspect', name: 'Leak suspect flag', description: 'Flags the ported side when it retains >64MB or more than 3x the original heap delta (>1MB) — a suspect, not a proof.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.on('bench:after', (payload) => {
      void (async () => {
        try {
          const p = payload as { cases?: unknown; samples?: unknown; generatedAt?: unknown; original?: unknown; ported?: unknown } | null;
          const a = toSide(p?.original);
          const b = toSide(p?.ported);
          if (!p || !a || !b) {
            ctx.log.warn('bench-memory: bench:after payload missing heap data — snapshot skipped');
            return;
          }
          const ops = Math.max(1, (typeof p.samples === 'number' ? p.samples : 0) * (typeof p.cases === 'number' ? p.cases : 0));
          const out = {
            ts: typeof p.generatedAt === 'string' ? p.generatedAt : nowIso(),
            ops,
            original: { ...a, bytesPerOp: Math.round((a.heapDelta / ops) * 100) / 100 },
            ported: { ...b, bytesPerOp: Math.round((b.heapDelta / ops) * 100) / 100 },
          };
          await writeJson(path.join(ctx.config.artifactsDir, 'bench-memory.json'), out);
          ctx.log.info(`bench-memory.json written (heap deltas: original ${a.heapDelta}B, ported ${b.heapDelta}B)`);
        } catch (err) {
          ctx.log.warn(`bench-memory: bench:after handler failed: ${String(err)}`);
        }
      })();
    });
    ctx.registerReporter(memoryReporter);
  },
};

export default m;
