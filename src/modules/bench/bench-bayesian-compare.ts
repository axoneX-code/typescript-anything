import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

type Side = { name: string; passMs: number[] };
type BenchFile = { unit?: string; cases?: number; original?: Side; ported?: Side };

async function readBench(artifactsDir: string): Promise<BenchFile | null> {
  const raw = await readJson(path.join(artifactsDir, 'bench.json'));
  return raw as BenchFile | null;
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** Deterministic seeded LCG (Numerical Recipes params) — reproducible bootstrap resamples. */
function makeLcg(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const benchBayesCommand: CommandSpec = {
  name: 'bench-bayes',
  summary: 'Bootstrap resampling (seeded LCG) of bench pass times: probability the ported side is faster plus a 95% CI of the difference.',
  usage: 'ta bench-bayes [--resamples 10000] [--seed 1337]',
  run: async (args, ctx: CliContext) => {
    const bench = await readBench(ctx.config.artifactsDir);
    const a = bench?.original;
    const b = bench?.ported;
    if (!a || !b || !a.passMs?.length || !b.passMs?.length) {
      ctx.log.error('no bench.json passMs for both sides — run `ta bench` first');
      return 2;
    }
    const A = a.passMs.filter((v) => typeof v === 'number' && Number.isFinite(v));
    const B = b.passMs.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (!A.length || !B.length) {
      ctx.log.error('bench.json passMs arrays contain no finite samples');
      return 2;
    }
    const resamples = Math.max(100, Math.floor(Number(args.flags.resamples) || 10_000));
    const seed = (Math.floor(Number(args.flags.seed) || 1337) >>> 0) || 1;
    const rand = makeLcg(seed);
    const nA = A.length;
    const nB = B.length;
    const diffs: number[] = [];
    let faster = 0;
    for (let r = 0; r < resamples; r++) {
      let sa = 0;
      for (let i = 0; i < nA; i++) sa += A[Math.floor(rand() * nA)];
      let sb = 0;
      for (let i = 0; i < nB; i++) sb += B[Math.floor(rand() * nB)];
      // > 0 means the original resample-mean is slower than the ported one.
      const d = sa / nA - sb / nB;
      diffs.push(d);
      if (d > 0) faster++;
    }
    diffs.sort((x, y) => x - y);
    const q = (p: number): number => diffs[Math.min(diffs.length - 1, Math.floor(p * diffs.length))];
    const lo = q(0.025);
    const hi = q(0.975);
    const opsPerPass = Math.max(1, typeof bench?.cases === 'number' ? bench.cases : 1);
    const perOpUs = (d: number): number => (d / opsPerPass) * 1000;
    const prob = faster / resamples;
    const significant = lo > 0 || hi < 0;

    ctx.log.info(`bootstrap: ${resamples} paired resamples (LCG seed ${seed}) over ${nA}/${nB} passes`);
    ctx.log.info(`P(ported faster) = ${(prob * 100).toFixed(1)}%`);
    ctx.log.info(
      `95% CI of per-op difference: [${perOpUs(lo).toFixed(2)}us, ${perOpUs(hi).toFixed(2)}us] — ` +
        `${significant ? 'significant (CI excludes 0)' : 'not significant (CI spans 0)'}`,
    );
    const out = {
      generatedAt: nowIso(),
      unit: bench?.unit ?? 'mixed',
      resamples,
      seed,
      opsPerPass,
      probPortedFaster: Math.round(prob * 1000) / 1000,
      meanDiffPassMs: r4(mean(diffs)),
      ci95: {
        loPassMs: r4(lo),
        hiPassMs: r4(hi),
        loPerOpUs: r4(perOpUs(lo)),
        hiPerOpUs: r4(perOpUs(hi)),
      },
      significant,
      interpretation: 'negative per-op differences mean the ported implementation is faster',
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-bayes.json'), out);
    ctx.log.info('bench-bayes.json written');
    return 0;
  },
};

const m: Module = {
  id: 'bench-bayesian-compare',
  name: 'Bench Bayesian Compare',
  category: 'bench',
  description: 'Bootstrap-resamples bench pass times with a seeded LCG to estimate the probability the ported side is faster and a 95% CI of the difference.',
  keywords: ['bench', 'bootstrap', 'bayesian', 'confidence-interval', 'statistics'],
  features: [
    { id: 'bench-bayesian-compare:bootstrap-resample', name: 'Bootstrap resampling', description: 'Re-samples both passMs arrays with replacement (default 10k iterations) and builds the per-pass mean-difference distribution.', kind: 'utility' },
    { id: 'bench-bayesian-compare:prob-faster', name: 'Probability ported faster', description: 'Fraction of resamples where the original mean is slower than the ported mean, reported as a percentage.', kind: 'utility' },
    { id: 'bench-bayesian-compare:ci95', name: '95% CI of difference', description: 'Percentile 2.5/97.5 interval of the mean difference, converted to per-op microseconds using the bench case count.', kind: 'utility' },
    { id: 'bench-bayesian-compare:seeded-lcg', name: 'Seeded LCG', description: 'Deterministic 1664525/1013904223 linear congruential generator makes every bootstrap reproducible via --seed.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(benchBayesCommand);
  },
};

export default m;
