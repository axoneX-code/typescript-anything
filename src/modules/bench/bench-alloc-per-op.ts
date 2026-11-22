import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { readJson, humanBytes } from '../../util.js';

type Side = { name: string; heapDelta: number };
type BenchFile = { unit?: string; cases?: number; samples?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const HEAVY_BYTES_PER_OP = 1024;

const allocReporter: ReporterSection = {
  id: 'bench-alloc',
  title: 'Allocation pressure (proxy)',
  order: 650,
  description: 'Per-op allocation proxy derived from heap deltas and op counts; flags implementations allocating over 1KB per op.',
  render: async (rctx): Promise<string> => {
    const bench = await readBench(rctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b) return '_No bench data — run `ta bench` to estimate per-op allocation pressure._';
    const ops = Math.max(1, (bench?.samples ?? 0) * (bench?.cases ?? 0));
    const bytesPerOp = (s: Side): number => (typeof s.heapDelta === 'number' ? s.heapDelta / ops : 0);
    const rows = [a, b].map((s) => ({
      name: s.name,
      heap: typeof s.heapDelta === 'number' ? `${s.heapDelta}B` : 'n/a',
      bytesPerOp: Math.round(bytesPerOp(s)),
      human: humanBytes(Math.max(0, bytesPerOp(s))),
      heavy: bytesPerOp(s) > HEAVY_BYTES_PER_OP,
    }));
    const lines: string[] = [];
    lines.push('### Allocation pressure (proxy)');
    lines.push('');
    lines.push('| impl | heap delta | bytes/op (approx) | verdict |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const r of rows) {
      lines.push(`| ${r.name} | ${r.heap} | ${r.human} | ${r.heavy ? `WARN: >1KB/op — allocation-heavy` : 'ok'} |`);
    }
    lines.push('');
    for (const r of rows.filter((x) => x.heavy)) {
      lines.push(`- \`${r.name}\` allocates ~${r.human}/op (heapDelta / ops) — above the 1KB/op heavy-allocation flag.`);
    }
    lines.push('- honest caveat: this is a *proxy*, not an allocation count — heapDelta is retained growth between two gc() points and GC timing (see `ta bench-gc`) can hide transient garbage entirely.');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'bench-alloc-per-op',
  name: 'Bench Allocation Per-Op',
  category: 'bench',
  description: 'Reports a per-op allocation proxy (heapDelta / ops) for each implementation and flags allocation-heavy sides above 1KB per op.',
  keywords: ['bench', 'allocation', 'memory', 'bytes-per-op', 'gc'],
  features: [
    { id: 'bench-alloc-per-op:alloc-proxy', name: 'Allocation proxy', description: 'Divides each side heapDelta by the measured op count (samples x cases) to approximate allocation pressure per operation.', kind: 'utility' },
    { id: 'bench-alloc-per-op:per-op-kb', name: 'Per-op KB display', description: 'Renders the proxy in human-readable B/KB units per implementation in a markdown table.', kind: 'report' },
    { id: 'bench-alloc-per-op:flag-heavy', name: 'Heavy allocation flag', description: 'Implementation rows over 1KB/op get a WARN verdict and an explanatory bullet — a lead worth chasing with `ta bench-heap`.', kind: 'detector' },
    { id: 'bench-alloc-per-op:caveat-honest', name: 'Honest caveat', description: 'States explicitly that retained-growth deltas under-approximate transient garbage and depend on GC timing.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(allocReporter);
  },
};

export default m;
