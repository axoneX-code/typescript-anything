import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Case } from '../types.js';
import { writeJsonlSync, writeJson, nowIso } from '../util.js';
import { caseId } from '../api.js';
import { callUnit, builtinInput } from '../runner.js';
import { createRng } from '../rng.js';

export const recordCommand: CommandSpec = {
  name: 'record',
  summary: 'Record runtime evidence (cases.jsonl): inputs -> outputs of the ORIGINAL code.',
  usage: 'ta record --entry <file> [--unit <name>] [--cases N] [--script <harness.mjs>] [--append]',
  run: async (args, ctx: CliContext) => {
    const started = Date.now();
    await ctx.app.bus.emit('record:before', {});
    const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const script = typeof args.flags.script === 'string' ? args.flags.script : null;
    let rows: Case[] = [];

    if (script) {
      // harness mode: the user script imports 'typescript-anything/api' and
      // records through recordCase/taRecord with TA_CASES_FILE set.
      const { spawnAsync } = await import('../util.js');
      const res = await spawnAsync(process.execPath, [path.resolve(ctx.config.root, script)], {
        cwd: ctx.config.root,
        env: { TA_CASES_FILE: casesFile },
        timeoutMs: ctx.config.bench.timeoutMs,
      });
      if (res.code !== 0) {
        ctx.log.error(`record script exited with code ${res.code}`);
        if (res.stderr) process.stderr.write(res.stderr.slice(0, 4000));
        return 1;
      }
      const { readJsonl } = await import('../util.js');
      rows = (await readJsonl(casesFile)).filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    } else {
      const entry = typeof args.flags.entry === 'string' ? args.flags.entry : null;
      if (!entry) {
        ctx.log.error('record requires --entry <file> (or --script <harness.mjs>)');
        return 2;
      }
      const entryAbs = path.resolve(ctx.config.root, entry);
      let mod: Record<string, unknown>;
      try {
        mod = (await import(pathToFileURL(entryAbs).href)) as Record<string, unknown>;
      } catch (err) {
        ctx.log.error(`cannot import entry ${entry}: ${String(err)}`);
        return 1;
      }
      const unitFilter = typeof args.flags.unit === 'string' ? args.flags.unit : null;
      const units = unitFilter
        ? [unitFilter]
        : Object.keys(mod).filter((k) => k !== 'default' && typeof mod[k] === 'function').slice(0, 64);
      if (!units.length) { ctx.log.error('no callable exports found; pass --unit <name>'); return 2; }

      const count = Number(args.flags.cases ?? ctx.config.record.cases) || 500;
      const rng = createRng(ctx.config.fuzz.seed);
      const corpora = ctx.app.plugins.corpora;
      let n = 0;
      for (const unit of units) {
        const fn = mod[unit];
        const spread = typeof fn === 'function' && fn.length > 1;
        for (let i = 0; i < count; i++) {
          const input = i % 2 === 0 || !corpora.length
            ? builtinInput(i, ctx.config.fuzz.seed + i)
            : corpora[(i + n) % corpora.length]!.generate(rng);
          const call = await callUnit(fn, input, { spread, timeoutMs: Math.min(ctx.config.bench.timeoutMs, 5000) });
          const encodedInput = ctx.app.serializer.encode(input);
          const row: Case = {
            id: caseId(unit, encodedInput),
            unit,
            input: encodedInput,
            ts: Date.now(),
            meta: { file: entry, args: spread ? 'spread' : 'single', origin: i % 2 === 0 ? 'builtin' : 'corpus' },
          };
          if (call.error) row.error = call.error as unknown as Case['error'];
          else row.output = ctx.app.serializer.encode(call.output);
          rows.push(row);
          await ctx.app.bus.emit('record:case', { id: row.id, unit });
          n++;
        }
      }
    }

    // dedupe by id (keep last), optional append to previous evidence
    const byId = new Map<string, Case>();
    for (const r of rows) byId.set(r.id, r);
    const unique = [...byId.values()];
    if (args.flags.append === true) {
      const { readJsonl } = await import('../util.js');
      const prior = (await readJsonl(casesFile)).filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
      for (const r of prior) if (!byId.has(r.id)) byId.set(r.id, r);
    }
    writeJsonlSync(casesFile, [...byId.values()]);
    await writeJson(path.join(ctx.config.artifactsDir, 'record.json'), {
      cases: unique.length, units: new Set(unique.map((r) => r.unit)).size,
      errors: unique.filter((r) => r.error).length, durationMs: Date.now() - started, generatedAt: nowIso(),
    });
    await ctx.app.bus.emit('record:after', { cases: unique.length });

    ctx.log.table([
      { metric: 'cases', value: String(unique.length) },
      { metric: 'units', value: String(new Set(unique.map((r) => r.unit)).size) },
      { metric: 'errors observed', value: String(unique.filter((r) => r.error).length) },
      { metric: 'duration', value: `${Date.now() - started}ms` },
    ]);
    ctx.log.info(`evidence written to ${casesFile}`);
    return 0;
  },
};
