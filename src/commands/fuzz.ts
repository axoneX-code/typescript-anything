import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext } from '../types.js';
import { writeJson, readJsonl, appendJsonl } from '../util.js';
import { createRng } from '../rng.js';
import { callUnit, builtinInput } from '../runner.js';
import { caseId } from '../api.js';

export const fuzzCommand: CommandSpec = {
  name: 'fuzz',
  summary: 'Adversarial input barrage from every registered corpus (unicode, floats, DST, regex traps…).',
  usage: 'ta fuzz --entry <file> [--unit <name>] [--rounds N] [--corpus <id>] [--harvest]',
  run: async (args, ctx: CliContext) => {
    const entry = typeof args.flags.entry === 'string' ? String(args.flags.entry) : null;
    if (!entry) { ctx.log.error('fuzz requires --entry <file>'); return 2; }
    const unit = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;
    const rounds = Number(args.flags.rounds ?? ctx.config.fuzz.rounds) || 128;
    const corpusFilter = typeof args.flags.corpus === 'string' ? String(args.flags.corpus) : null;

    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(path.resolve(ctx.config.root, entry)).href)) as Record<string, unknown>;
    } catch (err) {
      ctx.log.error(`cannot import entry ${entry}: ${String(err)}`);
      return 1;
    }
    const units = unit ? [unit] : Object.keys(mod).filter((k) => k !== 'default' && typeof mod[k] === 'function').slice(0, 32);
    if (!units.length) { ctx.log.error('no callable exports found'); return 2; }

    const corpora = ctx.app.plugins.corpora.filter((c) => !corpusFilter || c.id.includes(corpusFilter));
    const rng = createRng(ctx.config.fuzz.seed);
    await ctx.app.bus.emit('fuzz:before', { corpora: corpora.length, rounds });

    let run = 0;
    let threw = 0;
    let timeouts = 0;
    const crashers: Array<{ corpus: string; unit: string; error: string; inputPreview: string }> = [];
    const harvested: Array<Record<string, unknown>> = [];

    outer:
    for (let i = 0; i < rounds; i++) {
      for (const unitName of units) {
        const fn = mod[unitName];
        const spread = typeof fn === 'function' && fn.length > 1;
        const input = corpora.length
          ? corpora[i % corpora.length]!.generate(rng)
          : builtinInput(i, ctx.config.fuzz.seed + i);
        const corpusId = corpora.length ? corpora[i % corpora.length]!.id : 'core:builtin';
        const call = await callUnit(fn, input, { spread, timeoutMs: 2000 });
        run++;
        await ctx.app.bus.emit('fuzz:case', { corpus: corpusId, unit: unitName, ok: !call.error });
        if (call.timeout) {
          timeouts++;
          crashers.push({ corpus: corpusId, unit: unitName, error: 'TimeoutError', inputPreview: preview(input) });
          if (timeouts > 200) break outer; // runaway loop protection
        } else if (call.error) {
          threw++;
          if (crashers.length < 400) {
            const e = call.error as { name?: string; message?: string };
            crashers.push({ corpus: corpusId, unit: unitName, error: `${e.name ?? 'Error'}: ${e.message ?? ''}`.slice(0, 120), inputPreview: preview(input) });
          }
        } else if (ctx.config.fuzz.harvest && args.flags.harvest === true && run % 7 === 0) {
          const encoded = ctx.app.serializer.encode(input);
          harvested.push({
            id: caseId(unitName, encoded), unit: unitName, input: encoded,
            output: ctx.app.serializer.encode(call.output), ts: Date.now(),
            meta: { harvestedFrom: 'fuzz', corpus: corpusId },
          });
        }
      }
    }

    if (harvested.length) {
      const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
      for (const row of harvested) await appendJsonl(casesFile, row);
    }

    const report = {
      generatedAt: new Date().toISOString(),
      seed: ctx.config.fuzz.seed,
      rounds,
      corpora: corpora.length,
      units: units.length,
      inputs: run,
      threw,
      timeouts,
      crashers: crashers.slice(0, 100),
      harvested: harvested.length,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'fuzz.json'), report);
    await ctx.app.bus.emit('fuzz:after', report);

    ctx.log.table([
      { metric: 'corpora', value: String(corpora.length) },
      { metric: 'inputs fired', value: String(run) },
      { metric: 'threw', value: String(threw) },
      { metric: 'timeouts', value: String(timeouts) },
      { metric: 'harvested', value: String(harvested.length) },
    ]);
    for (const c of crashers.slice(0, 8)) ctx.log.warn(`crash: [${c.corpus}] ${c.unit}(${c.inputPreview}) -> ${c.error}`);
    ctx.log.info(`fuzz report written to ${path.join(ctx.config.artifactsDir, 'fuzz.json')}`);
    return 0;
  },
};

function preview(input: unknown): string {
  const s = (() => {
    try { return JSON.stringify(input); } catch { return String(input); }
  })();
  return (s ?? String(input)).slice(0, 40);
}
