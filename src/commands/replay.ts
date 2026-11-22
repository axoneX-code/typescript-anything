import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Case } from '../types.js';
import { writeJsonlSync, readJsonl, writeJson, nowIso } from '../util.js';
import { callUnit } from '../runner.js';

export const replayCommand: CommandSpec = {
  name: 'replay',
  summary: 'Re-run recorded cases against the PORTED code and store observed outputs.',
  usage: 'ta replay --entry <ported file> [--cases <file>] [--timeout ms]',
  run: async (args, ctx: CliContext) => {
    const entry = typeof args.flags.entry === 'string' ? args.flags.entry : null;
    if (!entry) { ctx.log.error('replay requires --entry <ported file>'); return 2; }
    const casesFile = typeof args.flags.cases === 'string'
      ? path.resolve(ctx.config.root, String(args.flags.cases))
      : path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const timeoutMs = Number(args.flags.timeout ?? Math.min(ctx.config.bench.timeoutMs, 10_000));

    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(path.resolve(ctx.config.root, entry)).href)) as Record<string, unknown>;
    } catch (err) {
      ctx.log.error(`cannot import entry ${entry}: ${String(err)}`);
      return 1;
    }

    const raw = await readJsonl(casesFile);
    const cases = raw.filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    if (!cases.length) { ctx.log.error(`no cases found in ${casesFile} — run \`ta record\` first`); return 2; }

    const replayFile = path.join(ctx.config.artifactsDir, 'replay.jsonl');
    const rows: Case[] = [];
    let missing = 0;
    let errors = 0;
    for (const c of cases) {
      const fn = mod[c.unit];
      if (typeof fn !== 'function') {
        missing++;
        const row: Case = { ...c, error: { name: 'MissingExport', message: `unit '${c.unit}' not exported by ${entry}` }, ts: Date.now() };
        rows.push(row);
        await ctx.app.bus.emit('replay:case', { id: c.id, unit: c.unit, status: 'missing' });
        continue;
      }
      const spread = c.meta && (c.meta as Record<string, unknown>).args === 'spread';
      const decodedInput = ctx.app.serializer.decode(c.input);
      const call = await callUnit(fn, decodedInput, { spread: !!spread, timeoutMs });
      const row: Case = { ...c, ts: Date.now() };
      delete row.output;
      if (call.error) { row.error = call.error as unknown as Case['error']; errors++; }
      else row.output = ctx.app.serializer.encode(call.output);
      rows.push(row);
      await ctx.app.bus.emit('replay:case', { id: c.id, unit: c.unit, status: call.error ? 'error' : 'ok' });
    }
    writeJsonlSync(replayFile, rows);
    await writeJson(path.join(ctx.config.artifactsDir, 'replay-summary.json'), {
      cases: rows.length, missing, errors, generatedAt: nowIso(),
    });
    await ctx.app.bus.emit('replay:after', { cases: rows.length, missing, errors });

    ctx.log.table([
      { metric: 'cases replayed', value: String(rows.length) },
      { metric: 'missing exports', value: String(missing) },
      { metric: 'threw errors', value: String(errors) },
    ]);
    ctx.log.info(`replay written to ${replayFile} — run \`ta diff\` next`);
    return 0;
  },
};
