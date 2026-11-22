import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, CliContext, Case } from '../types.js';
import { readJsonl, writeJson } from '../util.js';
import { callUnit } from '../runner.js';
import { deepCompare } from '../compare.js';

export const shadowCommand: CommandSpec = {
  name: 'shadow',
  summary: 'Run original and ported side-by-side on the same inputs; count live divergences.',
  usage: 'ta shadow --original <file> --ported <file> [--unit <name>] [--live]',
  run: async (args, ctx: CliContext) => {
    const original = typeof args.flags.original === 'string' ? String(args.flags.original) : null;
    const ported = typeof args.flags.ported === 'string' ? String(args.flags.ported) : null;
    if (!original || !ported) { ctx.log.error('shadow requires --original and --ported'); return 2; }
    const unit = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;

    const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const cases = (await readJsonl(casesFile)).filter((r): r is Case => !!r && typeof (r as Case).unit === 'string');
    const selected = unit ? cases.filter((c) => c.unit === unit) : cases;
    if (!selected.length) { ctx.log.error('no cases — run `ta record` first'); return 2; }

    let modA: Record<string, unknown>;
    let modB: Record<string, unknown>;
    try {
      modA = (await import(pathToFileURL(path.resolve(ctx.config.root, original)).href)) as Record<string, unknown>;
      modB = (await import(pathToFileURL(path.resolve(ctx.config.root, ported)).href)) as Record<string, unknown>;
    } catch (err) {
      ctx.log.error(`cannot import shadow targets: ${String(err)}`);
      return 1;
    }

    let equal = 0;
    let divergent = 0;
    const divergences: Array<{ id: string; unit: string; path?: string; reason?: string }> = [];
    const opts = { ...ctx.config.diff };
    for (const c of selected) {
      const spread = (c.meta as Record<string, unknown> | undefined)?.args === 'spread';
      const input = ctx.app.serializer.decode(c.input);
      const ra = await callUnit(modA[c.unit], input, { spread, timeoutMs: 5000 });
      const rb = await callUnit(modB[c.unit], input, { spread, timeoutMs: 5000 });
      const a = ra.error ? { $error: ra.error } : ctx.app.serializer.decode(ctx.app.serializer.encode(ra.output));
      const b = rb.error ? { $error: rb.error } : ctx.app.serializer.decode(ctx.app.serializer.encode(rb.output));
      const outcome = deepCompare(a, b, ctx.app.plugins.diffRules, opts);
      if (outcome.equal) equal++;
      else {
        divergent++;
        if (divergences.length < 200) divergences.push({ id: c.id, unit: c.unit, path: outcome.path, reason: outcome.reason });
      }
      if (args.flags.live === true) process.stdout.write(outcome.equal ? '.' : 'X');
    }
    if (args.flags.live === true) process.stdout.write('\n');

    const report = { generatedAt: new Date().toISOString(), inputs: selected.length, equal, divergent, divergences };
    await writeJson(path.join(ctx.config.artifactsDir, 'shadow.json'), report);
    ctx.log.table([
      { metric: 'inputs', value: String(selected.length) },
      { metric: 'equal', value: String(equal) },
      { metric: 'divergent', value: String(divergent) },
    ]);
    for (const d of divergences.slice(0, 6)) ctx.log.warn(`${d.unit} ${d.id} @ ${d.path ?? ''} — ${d.reason}`);
    return divergent === 0 ? 0 : 1;
  },
};
