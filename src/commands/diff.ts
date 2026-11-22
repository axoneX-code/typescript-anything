import path from 'node:path';
import type { CommandSpec, CliContext, Case, CaseDiff, DiffReport } from '../types.js';
import { readJsonl, writeJson } from '../util.js';
import { deepCompare } from '../compare.js';

export const diffCommand: CommandSpec = {
  name: 'diff',
  summary: 'Compare recorded vs replayed outputs with tolerance rules. THE proof step.',
  usage: 'ta diff [--cases <file>] [--replay <file>] [--profile exact|float|loose] [--max-show N]',
  run: async (args, ctx: CliContext) => {
    const casesFile = typeof args.flags.cases === 'string' ? path.resolve(ctx.config.root, String(args.flags.cases)) : path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const replayFile = typeof args.flags.replay === 'string' ? path.resolve(ctx.config.root, String(args.flags.replay)) : path.join(ctx.config.artifactsDir, 'replay.jsonl');
    const profileOverride = typeof args.flags.profile === 'string' ? String(args.flags.profile) : null;

    const rawCases = await readJsonl(casesFile);
    const rawReplay = await readJsonl(replayFile);
    const cases = rawCases.filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    const replays = rawReplay.filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    if (!cases.length) { ctx.log.error('no recorded cases — run `ta record` first'); return 2; }
    if (!replays.length) { ctx.log.error('no replay results — run `ta replay --entry <ported>` first'); return 2; }
    const replayById = new Map(replays.map((r) => [r.id, r]));

    const opts = { ...ctx.config.diff };
    if (profileOverride === 'exact') { opts.floatRelEps = 0; opts.nanEquals = false; opts.minusZeroStrict = true; opts.unicodeNormalization = 'none'; }
    if (profileOverride === 'loose') { opts.floatRelEps = 1e-6; opts.nanEquals = true; opts.minusZeroStrict = false; }

    await ctx.app.bus.emit('diff:before', { cases: cases.length, profile: opts.profile });
    const results: CaseDiff[] = [];
    let equal = 0, divergent = 0, errors = 0;
    for (const c of cases) {
      const r = replayById.get(c.id);
      if (!r) {
        results.push({ id: c.id, unit: c.unit, status: 'error', reason: 'no replay row for case' });
        errors++;
        continue;
      }
      if (c.error || r.error) {
        // one threw, the other did not -> divergence; both threw -> compare error identity
        if (c.error && r.error) {
          const sameName = (c.error as { name?: string }).name === (r.error as { name?: string }).name;
          const sameMessage = (c.error as { message?: string }).message === (r.error as { message?: string }).message;
          if (sameName && sameMessage) { results.push({ id: c.id, unit: c.unit, status: 'equal' }); equal++; }
          else {
            results.push({
              id: c.id, unit: c.unit, status: 'divergent', path: '$.error',
              reason: `error mismatch: ${(c.error as { name: string }).name}:"${(c.error as { message: string }).message.slice(0, 60)}" vs ${(r.error as { name: string }).name}:"${(r.error as { message: string }).message.slice(0, 60)}"`,
            });
            divergent++;
          }
        } else {
          const threwSide = c.error ? 'original' : 'ported';
          results.push({ id: c.id, unit: c.unit, status: 'divergent', path: '$.error', reason: `${threwSide} threw, the other returned` });
          divergent++;
        }
        continue;
      }
      const a = ctx.app.serializer.decode(c.output);
      const b = ctx.app.serializer.decode(r.output);
      const outcome = deepCompare(a, b, ctx.app.plugins.diffRules, opts);
      if (outcome.equal) { results.push({ id: c.id, unit: c.unit, status: 'equal' }); equal++; }
      else {
        results.push({ id: c.id, unit: c.unit, status: 'divergent', path: outcome.path, reason: outcome.reason });
        divergent++;
      }
      await ctx.app.bus.emit('diff:case', { id: c.id, unit: c.unit, status: outcome.equal ? 'equal' : 'divergent' });
    }

    const report: DiffReport = {
      total: cases.length,
      equal,
      divergent,
      errors,
      cases: results,
      tolerance: opts as unknown as Record<string, unknown>,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'diff.json'), report);
    await ctx.app.bus.emit('diff:after', report);

    const show = Number(args.flags['max-show'] ?? 8);
    ctx.log.table([
      { metric: 'cases', value: String(cases.length) },
      { metric: 'equal', value: String(equal) },
      { metric: 'divergent', value: String(divergent) },
      { metric: 'replay errors', value: String(errors) },
    ]);
    for (const d of results.filter((r) => r.status !== 'equal').slice(0, show)) {
      ctx.log.warn(`${d.status}: ${d.unit} ${d.id} @ ${d.path ?? ''} — ${d.reason}`);
    }
    ctx.log.info(divergent + errors === 0
      ? `PROOF: 100% behavioral parity across ${cases.length} cases`
      : `divergence detected (${divergent}) — see ${path.join(ctx.config.artifactsDir, 'diff.json')}`);
    return divergent + errors === 0 ? 0 : 1;
  },
};
