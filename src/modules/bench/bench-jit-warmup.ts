import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; warmup?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

type WarmupAnalysis = {
  impl: string; n: number; firstMs: number; medianMs: number; factor: number;
  insufficient: boolean; decreasingPrefix: number; tierUp: boolean; advice: string;
};

function analyze(side: Side, warmupCfg: number): WarmupAnalysis {
  const xs = (side.passMs ?? []).filter((v) => typeof v === 'number' && Number.isFinite(v));
  const first = xs.length ? xs[0] : 0;
  const med = median(xs);
  const factor = med > 0 ? first / med : 0;
  const insufficient = factor > 2;
  let mono = 0;
  while (mono + 1 < xs.length && xs[mono] > xs[mono + 1]) mono++;
  const head = xs.slice(0, Math.min(3, xs.length));
  const tail = xs.slice(-Math.min(3, xs.length));
  const headMed = median(head);
  const tailMed = median(tail);
  const tierUp = mono >= 3 || (tailMed > 0 && headMed > 1.25 * tailMed);
  const advice = insufficient
    ? `insufficient warmup: first pass is ${factor.toFixed(2)}x the median — raise --warmup (currently ${warmupCfg}) to at least ${Math.ceil(warmupCfg * factor)} and re-run`
    : `warmup adequate: first pass is ${factor.toFixed(2)}x the median (${warmupCfg} warmup iterations kept)`;
  return {
    impl: side.name,
    n: xs.length,
    firstMs: Math.round(first * 1000) / 1000,
    medianMs: Math.round(med * 1000) / 1000,
    factor: Math.round(factor * 1000) / 1000,
    insufficient,
    decreasingPrefix: mono,
    tierUp,
    advice,
  };
}

const row = (w: WarmupAnalysis): Record<string, unknown> => ({
  impl: w.impl,
  n: w.n,
  'first(ms)': w.firstMs,
  'median(ms)': w.medianMs,
  'first/median': w.factor,
  warmup: w.insufficient ? 'INSUFFICIENT' : 'ok',
  'tier-up': w.tierUp ? 'yes' : 'no',
});

const benchWarmupCommand: CommandSpec = {
  name: 'bench-warmup',
  summary: 'Analyzes bench.json for JIT warmup adequacy: first pass vs median, tier-up detection, and warmup advice.',
  usage: 'ta bench-warmup',
  run: async (_args, ctx: CliContext) => {
    const bench = await readBench(ctx.config.artifactsDir);
    if (!bench?.original || !bench?.ported) {
      ctx.log.error('no bench.json with both sides — run `ta bench` first');
      return 2;
    }
    const warmupCfg = typeof bench.warmup === 'number' ? bench.warmup : 0;
    const original = analyze(bench.original, warmupCfg);
    const ported = analyze(bench.ported, warmupCfg);
    ctx.log.table([row(original), row(ported)]);
    for (const w of [original, ported]) {
      if (w.n < 3) ctx.log.warn(`${w.impl}: only ${w.n} passes recorded — warmup analysis needs at least 3`);
      ctx.log.info(`${w.impl}: ${w.advice}`);
      if (w.tierUp) {
        ctx.log.warn(`${w.impl}: tier-up detected — ${w.decreasingPrefix} monotonically decreasing passes at the start; early passes still compiling/tiering`);
      }
    }
    const out = {
      generatedAt: nowIso(),
      unit: bench.unit ?? 'mixed',
      warmupConfigured: warmupCfg,
      rule: 'first pass > 2x median => insufficient warmup',
      original,
      ported,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-warmup.json'), out);
    ctx.log.info('bench-warmup.json written');
    return 0;
  },
};

const m: Module = {
  id: 'bench-jit-warmup',
  name: 'Bench JIT Warmup',
  category: 'bench',
  description: 'Detects insufficient JIT warmup in bench runs by comparing first-pass vs median pass times and spotting tier-up signatures.',
  keywords: ['bench', 'warmup', 'jit', 'tier-up', 'v8'],
  features: [
    { id: 'bench-jit-warmup:first-vs-median', name: 'First vs median', description: 'Compares the first pass time against the median of all passes for each implementation.', kind: 'utility' },
    { id: 'bench-jit-warmup:warmup-factor', name: 'Warmup factor', description: 'Reports first/median as a ratio and warns "insufficient warmup" when it exceeds 2x.', kind: 'detector' },
    { id: 'bench-jit-warmup:tier-up-detect', name: 'Tier-up detection', description: 'Flags JIT tier-up signatures: 3+ monotonically decreasing opening passes, or first-third median >1.25x the last-third median.', kind: 'detector' },
    { id: 'bench-jit-warmup:warmup-advice', name: 'Warmup advice', description: 'Suggests a concrete --warmup value (ceil(warmup x factor)) whenever the current warmup looks insufficient.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(benchWarmupCommand);
  },
};

export default m;
