import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, readJsonl, writeJson, nowIso } from '../../util.js';

type MixEntry = { unit: string; weight?: number };
type CaseRow = { unit: string; input: unknown; meta?: Record<string, unknown> };
type UnitResult = { unit: string; weight: number; perOpA: number; perOpB: number; speedup: number };

const r4 = (v: number): number => Math.round(v * 10000) / 10000;

async function readMix(mixFile: string): Promise<MixEntry[]> {
  try {
    const parsed = JSON.parse(await fsp.readFile(mixFile, 'utf8')) as unknown;
    return Array.isArray(parsed) ? (parsed as MixEntry[]) : [];
  } catch {
    return [];
  }
}

async function loadTarget(root: string, file: string): Promise<Record<string, unknown> | null> {
  try {
    return (await import(pathToFileURL(path.resolve(root, file)).href)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const benchMixCommand: CommandSpec = {
  name: 'bench-mix',
  summary: 'Measures each unit in a weighted op mix (.ta/opmix.json) and computes the weighted throughput score from per-unit per-op numbers.',
  usage: 'ta bench-mix [--original <js>] [--ported <ts>] [--samples N] [--warmup N]',
  run: async (args, ctx: CliContext) => {
    const mixFile = path.join(ctx.config.artifactsDir, 'opmix.json');
    const mix = await readMix(mixFile);
    if (!mix.length || mix.some((e) => !e || typeof e.unit !== 'string')) {
      ctx.log.error(`missing/invalid op mix: write ${mixFile} as [{"unit":"parseRow","weight":3},{"unit":"serialize","weight":1}]`);
      return 2;
    }
    let a = typeof args.flags.original === 'string' ? String(args.flags.original) : null;
    let b = typeof args.flags.ported === 'string' ? String(args.flags.ported) : null;
    if (!a || !b) {
      const manifest = await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'));
      const files = (manifest?.files ?? []) as Array<{ src: string; out: string }>;
      if (!Array.isArray(files) || !files.length) {
        ctx.log.error('bench-mix requires --original and --ported (or a port-manifest entry)');
        return 2;
      }
      a ??= files[0]?.src ?? null;
      b ??= files[0]?.out ?? null;
    }
    if (!a || !b) {
      ctx.log.error('could not resolve benchmark targets for the mix');
      return 2;
    }
    const modA = await loadTarget(ctx.config.root, a);
    const modB = await loadTarget(ctx.config.root, b);
    if (!modA || !modB) {
      ctx.log.error(`cannot import mix targets (original=${a}, ported=${b})`);
      return 1;
    }
    const cases = (await readJsonl(path.join(ctx.config.artifactsDir, 'cases.jsonl')))
      .filter((r) => typeof (r as { unit?: unknown }).unit === 'string') as CaseRow[];
    if (!cases.length) {
      ctx.log.error('no recorded cases — run `ta record` first so each mix unit has real inputs');
      return 2;
    }
    const samples = Math.max(3, Math.floor(Number(args.flags.samples) || 10));
    const warmup = Math.max(1, Math.floor(Number(args.flags.warmup) || 2));

    const timeUnit = async (unit: string, mod: Record<string, unknown>): Promise<number | null> => {
      const fn = mod[unit];
      if (typeof fn !== 'function') return null;
      const unitCases = cases.filter((c) => c.unit === unit);
      if (!unitCases.length) return null;
      const inputs = unitCases.map((c) => ({
        input: ctx.app.serializer.decode(c.input),
        spread: c.meta?.args === 'spread',
      }));
      const call = async (input: unknown, spread: boolean): Promise<void> => {
        if (spread) await (fn as (...xs: unknown[]) => unknown)(...(Array.isArray(input) ? input : [input]));
        else await (fn as (x: unknown) => unknown)(input);
      };
      for (let w = 0; w < warmup; w++) {
        for (const inp of inputs) await call(inp.input, inp.spread);
      }
      const t0 = performance.now();
      let ops = 0;
      for (let s = 0; s < samples; s++) {
        for (const inp of inputs) {
          await call(inp.input, inp.spread);
          ops++;
        }
      }
      const ms = performance.now() - t0;
      return ops > 0 ? ms / ops : null;
    };

    const results: UnitResult[] = [];
    const skipped: string[] = [];
    for (const entry of mix) {
      const weight = typeof entry.weight === 'number' && entry.weight > 0 ? entry.weight : 1;
      const perA = await timeUnit(entry.unit, modA);
      const perB = await timeUnit(entry.unit, modB);
      if (perA === null || perB === null || perA <= 0 || perB <= 0) {
        skipped.push(entry.unit);
        ctx.log.warn(`mix unit '${entry.unit}' skipped — needs recorded cases and matching exports on both sides`);
        continue;
      }
      results.push({ unit: entry.unit, weight, perOpA: perA, perOpB: perB, speedup: perA / perB });
    }
    if (!results.length) {
      ctx.log.error('no mix units could be measured — check the mix file and recorded cases');
      return 2;
    }
    const wSum = results.reduce((acc, r) => acc + r.weight, 0);
    const weightedPerOpA = results.reduce((acc, r) => acc + r.weight * r.perOpA, 0) / wSum;
    const weightedPerOpB = results.reduce((acc, r) => acc + r.weight * r.perOpB, 0) / wSum;
    const weightedThroughput = results.reduce((acc, r) => acc + r.weight / r.perOpB, 0) / wSum;
    const weightedSpeedup = results.reduce((acc, r) => acc + r.weight * r.speedup, 0) / wSum;

    ctx.log.table(results.map((r) => ({
      unit: r.unit,
      weight: r.weight,
      'perOpA(us)': r4(r.perOpA * 1000),
      'perOpB(us)': r4(r.perOpB * 1000),
      speedup: `${r4(r.speedup)}x`,
    })));
    ctx.log.info(`weighted per-op: original ${r4(weightedPerOpA * 1000)}us vs ported ${r4(weightedPerOpB * 1000)}us (weight-normalized)`);
    ctx.log.info(`weighted throughput score (ported): ${r4(weightedThroughput)} ops/sec — weighted speedup ${r4(weightedSpeedup)}x`);

    const unitsDir = path.join(ctx.config.artifactsDir, 'bench-units');
    await fsp.mkdir(unitsDir, { recursive: true });
    for (const r of results) {
      const slug = r.unit.replace(/[^A-Za-z0-9._-]+/g, '_');
      await writeJson(path.join(unitsDir, `${slug}.json`), { generatedAt: nowIso(), ...r });
    }
    const out = {
      generatedAt: nowIso(),
      mixFile,
      samples,
      warmup,
      skipped,
      units: results,
      weighted: {
        perOpA: r4(weightedPerOpA),
        perOpB: r4(weightedPerOpB),
        throughputOpsPerSec: r4(weightedThroughput),
        speedup: r4(weightedSpeedup),
      },
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'bench-mix.json'), out);
    ctx.log.info(`bench-mix.json written (${results.length} units, ${skipped.length} skipped)`);
    return 0;
  },
};

const m: Module = {
  id: 'bench-opmix',
  name: 'Bench Op Mix',
  category: 'bench',
  description: 'Measures per-unit timing and combines weighted operation mixes into a single weighted throughput score from real recorded cases.',
  keywords: ['bench', 'mix', 'weighted', 'throughput', 'workload'],
  features: [
    { id: 'bench-opmix:weighted-mix', name: 'Weighted mix', description: 'Combines per-unit per-op numbers using per-unit weights into weight-normalized per-op figures for both implementations.', kind: 'utility' },
    { id: 'bench-opmix:throughput-score', name: 'Throughput score', description: 'Computes the weighted ops/sec score (sum weight/perOpB over sum weight) plus a weighted speedup for the ported side.', kind: 'utility' },
    { id: 'bench-opmix:mix-file', name: 'Mix file', description: 'Reads .ta/opmix.json — an array of {unit, weight} entries — and validates/report missing units instead of guessing.', kind: 'command' },
    { id: 'bench-opmix:per-unit-weights', name: 'Per-unit weights', description: 'Weights default to 1 when omitted, and each measured unit is persisted to .ta/bench-units/<unit>.json for later comparison.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(benchMixCommand);
  },
};

export default m;
