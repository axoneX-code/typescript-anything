import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Case } from '../types.js';
import { readJsonl, readJson, writeJson } from '../util.js';
import { callUnit } from '../runner.js';

interface Side { name: string; passMs: number[]; perOpMs: number; p50: number; p95: number; p99: number; heapDelta: number; }

export const benchCommand: CommandSpec = {
  name: 'bench',
  summary: 'Benchmark original vs ported over the recorded case set (p50/p95/p99 + memory).',
  usage: 'ta bench --original <file> --ported <file> [--unit <name>] [--samples N] [--warmup N]',
  run: async (args, ctx: CliContext) => {
    const original = typeof args.flags.original === 'string' ? String(args.flags.original) : null;
    const ported = typeof args.flags.ported === 'string' ? String(args.flags.ported) : null;
    let a = original;
    let b = ported;
    if (!a || !b) {
      const manifest = await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'));
      const files = (manifest?.files ?? []) as Array<{ src: string; out: string }>;
      if (!files.length) { ctx.log.error('bench requires --original and --ported (or a port-manifest with entries)'); return 2; }
      a ??= files[0]!.src;
      b ??= files[0]!.out;
    }
    const unit = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;

    const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const cases = (await readJsonl(casesFile)).filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    const selected = unit ? cases.filter((c) => c.unit === unit) : cases;
    if (!selected.length) { ctx.log.error('no recorded cases for benchmarking — run `ta record` first'); return 2; }

    let modA: Record<string, unknown>;
    let modB: Record<string, unknown>;
    try {
      modA = (await import(pathToFileURL(path.resolve(ctx.config.root, a!)).href)) as Record<string, unknown>;
      modB = (await import(pathToFileURL(path.resolve(ctx.config.root, b!)).href)) as Record<string, unknown>;
    } catch (err) {
      ctx.log.error(`cannot import benchmark targets: ${String(err)}`);
      return 1;
    }
    const inputs = selected.map((c) => ({
      fnA: modA[c.unit] as unknown,
      fnB: modB[c.unit] as unknown,
      input: ctx.app.serializer.decode(c.input),
      spread: (c.meta as Record<string, unknown> | undefined)?.args === 'spread',
    })).filter((i) => typeof i.fnA === 'function' || typeof i.fnB === 'function');

    const samples = Number(args.flags.samples ?? ctx.config.bench.samples) || 30;
    const warmup = Number(args.flags.warmup ?? ctx.config.bench.warmup) || 5;

    await ctx.app.bus.emit('bench:before', { samples, warmup, cases: selected.length });
    const sideA = await runSide('original', inputs, 'fnA', samples, warmup);
    const sideB = await runSide('ported', inputs, 'fnB', samples, warmup);

    const speedup = sideB.perOpMs > 0 ? sideA.perOpMs / sideB.perOpMs : Infinity;
    const report = {
      generatedAt: new Date().toISOString(),
      unit: unit ?? 'mixed',
      cases: selected.length,
      samples, warmup,
      original: sideA,
      ported: sideB,
      speedup: Number.isFinite(speedup) ? Number(speedup.toFixed(3)) : null,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench.json'), report);
    await ctx.app.bus.emit('bench:after', report);

    ctx.log.table([
      { impl: 'original', 'per-op': `${(sideA.perOpMs * 1000).toFixed(2)}µs`, p50: `${sideA.p50.toFixed(2)}ms`, p95: `${sideA.p95.toFixed(2)}ms`, heap: `${sideA.heapDelta}B` },
      { impl: 'ported', 'per-op': `${(sideB.perOpMs * 1000).toFixed(2)}µs`, p50: `${sideB.p50.toFixed(2)}ms`, p95: `${sideB.p95.toFixed(2)}ms`, heap: `${sideB.heapDelta}B` },
    ]);
    ctx.log.info(speedup >= 1
      ? `speedup: ${speedup.toFixed(2)}x (original ${(sideA.perOpMs * 1000).toFixed(2)}µs -> ported ${(sideB.perOpMs * 1000).toFixed(2)}µs per op)`
      : `slowdown: ${(1 / speedup).toFixed(2)}x — keep iterating or accept the tradeoff`);
    return 0;
  },
};

async function runSide(
  name: string,
  inputs: Array<{ fnA: unknown; fnB: unknown; input: unknown; spread: boolean }>,
  which: 'fnA' | 'fnB',
  samples: number,
  warmup: number,
): Promise<Side> {
  for (let i = 0; i < warmup; i++) {
    for (const inp of inputs) {
      await callUnit(inp[which], inp.input, { spread: inp.spread, timeoutMs: 5000 });
    }
  }
  global.gc?.(); // no-op unless node runs with --expose-gc
  const heapBefore = process.memoryUsage().heapUsed;
  const passMs: number[] = [];
  let ops = 0;
  for (let s = 0; s < samples; s++) {
    const t0 = performance.now();
    for (const inp of inputs) {
      await callUnit(inp[which], inp.input, { spread: inp.spread, timeoutMs: 5000 });
      ops++;
    }
    passMs.push(performance.now() - t0);
  }
  global.gc?.();
  const heapDelta = process.memoryUsage().heapUsed - heapBefore;
  const sorted = [...passMs].sort((x, y) => x - y);
  const pct = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const total = passMs.reduce((acc, t) => acc + t, 0);
  return { name, passMs, perOpMs: ops > 0 ? total / ops : 0, p50: pct(0.5), p95: pct(0.95), p99: pct(0.99), heapDelta };
}
