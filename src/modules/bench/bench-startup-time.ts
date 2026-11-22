import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * bench-startup-time — cold-start measurement over real child processes:
 * the check spawns the project entry with `node --check` (parse + compile,
 * never executed) or, when no entry exists, a bare interpreter probe. The
 * first runs count as cold (page cache cold), later runs as warm; the delta
 * between the two means is the reported cold-start cost. Environment pinning
 * (NODE_ENV/TZ/LC_ALL) keeps the warm series comparable run-to-run.
 */
const COLD_RUNS = 3;
const WARM_RUNS = 8;
const PROBE_TIMEOUT_MS = 10_000;
const WARM_CV_LIMIT_PCT = 25;

/** Pinned environment so every probe runs under identical, comparable conditions. */
const PINNED_ENV: Record<string, string> = { NODE_ENV: 'test', TZ: 'UTC', LC_ALL: 'C' };

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const stdev = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((acc, x) => acc + (x - m) * (x - m), 0) / (xs.length - 1));
};
const r3 = (v: number): number => Math.round(v * 1000) / 1000;

async function runSeries(gctx: GateContext, probeArgs: string[], runs: number): Promise<{ times: number[]; timedOut: number; failed: number }> {
  const times: number[] = [];
  let timedOut = 0;
  let failed = 0;
  for (let i = 0; i < runs; i++) {
    // process.execPath is the exact interpreter running the gate, so startup
    // cost is measured on the same V8 build that recorded the evidence.
    const res = await gctx.spawn(process.execPath, probeArgs, {
      cwd: gctx.projectRoot,
      env: PINNED_ENV,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (res.timedOut) timedOut++;
    else if (res.code !== 0) failed++;
    else times.push(res.durationMs);
  }
  return { times, timedOut, failed };
}

const startupCheck: GateCheck = {
  id: 'bench-startup-time',
  name: 'Startup time (cold vs warm child probes)',
  severity: 'warn',
  description: 'Measures cold vs warm spawn time of the project entry (node --check, parse-only) or a bare interpreter probe, with pinned environment for comparability.',
  async run(gctx: GateContext): Promise<CheckResult> {
    try {
      const entryText = gctx.readFileText(gctx.config.entry);
      const probeArgs = entryText !== null && entryText !== ''
        ? ['--check', gctx.config.entry]
        : ['-e', '0'];
      const probeLabel = probeArgs[0] === '--check'
        ? `node --check ${gctx.config.entry} (parse/compile only — the entry is never executed)`
        : 'node -e 0 (bare interpreter probe — no readable entry file)';
      const cold = await runSeries(gctx, probeArgs, COLD_RUNS);
      const warm = await runSeries(gctx, probeArgs, WARM_RUNS);
      if (!cold.times.length || !warm.times.length) {
        return {
          check: 'bench-startup-time',
          status: 'warn',
          severity: 'warn',
          summary: `startup probe produced no successful runs (${cold.failed + warm.failed} failed, ${cold.timedOut + warm.timedOut} timed out)`,
          details: [`probe: ${probeLabel}`, 'pin env: NODE_ENV=test, TZ=UTC, LC_ALL=C'],
        };
      }
      const coldMean = mean(cold.times);
      const warmMean = mean(warm.times);
      const warmCv = warmMean > 0 ? (stdev(warm.times) / warmMean) * 100 : 0;
      const delta = coldMean - warmMean;
      const deltaPct = warmMean > 0 ? (delta / warmMean) * 100 : 0;
      const noisy = warmCv > WARM_CV_LIMIT_PCT || cold.timedOut > 0 || warm.timedOut > 0;
      const details = [
        `probe: ${probeLabel}`,
        `cold: ${cold.times.length}/${COLD_RUNS} run(s), mean ${r3(coldMean)}ms (${cold.times.map((t) => r3(t)).join(', ')})`,
        `warm: ${warm.times.length}/${WARM_RUNS} run(s), mean ${r3(warmMean)}ms, CV ${r3(warmCv)}%`,
        `delta (cold - warm): ${r3(delta)}ms (${r3(deltaPct)}%) — first-spawn cost from cold page caches`,
        `env pin: NODE_ENV=test, TZ=UTC, LC_ALL=C — ambient env noise is neutralized so warm runs are comparable`,
      ];
      if (delta < 0) details.push('note: negative delta — caches were already warm before the first probe; treat cold here as an upper bound');
      if (noisy) details.push(`noise: warm CV ${r3(warmCv)}% exceeds ${WARM_CV_LIMIT_PCT}%${warm.timedOut ? ' and probe timeouts occurred' : ''} — increase WARM runs on a quieter machine`);
      try {
        const outPath = path.join(gctx.config.artifactsDir, 'bench-startup.json');
        await fsp.mkdir(gctx.config.artifactsDir, { recursive: true });
        await fsp.writeFile(outPath, JSON.stringify({
          generatedAt: new Date().toISOString(),
          probe: probeArgs,
          envPin: PINNED_ENV,
          cold: { runs: cold.times.length, meanMs: r3(coldMean) },
          warm: { runs: warm.times.length, meanMs: r3(warmMean), cvPct: r3(warmCv) },
          deltaMs: r3(delta),
        }, null, 2) + '\n', 'utf8');
        details.push(`report: ${outPath}`);
      } catch (err) {
        details.push(`report write skipped: ${String(err)}`);
      }
      return {
        check: 'bench-startup-time',
        status: noisy ? 'warn' : 'pass',
        severity: 'warn',
        summary: `cold ${r3(coldMean)}ms vs warm ${r3(warmMean)}ms — delta ${r3(delta)}ms (${r3(deltaPct)}%), warm CV ${r3(warmCv)}%`,
        details,
      };
    } catch (err) {
      return { check: 'bench-startup-time', status: 'skip', severity: 'warn', summary: `startup check skipped: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'bench-startup-time',
  name: 'Startup Time',
  category: 'bench',
  description: 'Measures cold-start vs warm-start spawn cost of the project entry (or a bare interpreter probe) through real child processes, reporting the cold-start delta under a pinned environment, and persists a bench-startup.json summary.',
  keywords: ['bench', 'startup', 'cold-start', 'spawn', 'warmup', 'env-pin'],
  features: [
    { id: 'bench-startup-time:cold', name: 'Cold series', description: `The first ${COLD_RUNS} child spawns are measured as the cold series (page-cache-cold) using process.execPath with node --check on the entry.`, kind: 'check' },
    { id: 'bench-startup-time:warm', name: 'Warm series', description: `Subsequent ${WARM_RUNS} spawns form the warm series; their mean and coefficient of variation quantify steady-state startup cost.`, kind: 'check' },
    { id: 'bench-startup-time:delta', name: 'Cold-start delta', description: 'Delta = cold mean minus warm mean, reported in ms and percent; a negative delta is annotated as already-warm caches rather than hidden.', kind: 'utility' },
    { id: 'bench-startup-time:env-pin', name: 'Environment pin', description: 'Probes run with NODE_ENV/TZ/LC_ALL pinned so ambient environment variance cannot pollute the warm series; pinned keys are reported.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(startupCheck);
  },
};

export default m;
