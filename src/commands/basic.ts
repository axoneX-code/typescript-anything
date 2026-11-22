import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, ParsedArgs, CliContext } from '../types.js';
import { atomicWrite } from '../util.js';

export const VERSION = '4.0.0';

export const versionCommand: CommandSpec = {
  name: 'version',
  summary: 'Print version and exit.',
  usage: 'ta version',
  run: async (_args, ctx) => {
    ctx.log.info(`typescript-anything v${VERSION} (node ${process.version})`);
    return 0;
  },
};

export const initCommand: CommandSpec = {
  name: 'init',
  summary: 'Create a ta.config.json with sensible defaults.',
  usage: 'ta init',
  run: async (_args, ctx) => {
    const file = path.join(ctx.config.root, 'ta.config.json');
    if (await fsp.stat(file).then(() => true, () => false)) {
      ctx.log.info(`ta.config.json already exists — nothing to do (${file})`);
      return 0;
    }
    const body = {
      version: 1,
      entry: ctx.config.raw.entry ?? '.',
      artifactsDir: '.ta',
      record: { cases: 500 },
      diff: { profile: 'float', floatRelEps: 1e-9 },
      gate: { failOn: ['diff', 'typecheck', 'size', 'marker', 'exports'] },
      bench: { samples: 30, warmup: 5 },
      fuzz: { seed: 424242, rounds: 128 },
    };
    await atomicWrite(file, JSON.stringify(body, null, 2) + '\n');
    ctx.log.info(`created ${file} — edit it or run \`ta doctor\` next`);
    return 0;
  },
};

export const modulesCommand: CommandSpec = {
  name: 'modules',
  summary: 'Inspect the module registry: list | count | info <id>.',
  usage: 'ta modules [list|count|info <id>] [--category <cat>] [--json]',
  run: async (args: ParsedArgs, ctx: CliContext) => {
    const sub = args.positionals[0] ?? 'list';
    const category = typeof args.flags.category === 'string' ? args.flags.category : null;
    const json = args.flags.json === true;
    const mods = ctx.app.registry.modules.filter((m) => !category || m.module.category === category);
    if (sub === 'count') {
      if (json) process.stdout.write(JSON.stringify({ modules: mods.length, features: ctx.app.registry.features.length }) + '\n');
      else ctx.log.info(`modules: ${mods.length}${category ? ` (${category})` : ''} — features: ${ctx.app.registry.features.length}`);
      return 0;
    }
    if (sub === 'info') {
      const id = args.positionals[1];
      const rec = id ? ctx.app.registry.moduleById(id) : undefined;
      if (!rec) { ctx.log.error(`no module '${id}'`); return 2; }
      if (json) process.stdout.write(JSON.stringify(rec.module, null, 2) + '\n');
      else {
        ctx.log.info(`${rec.module.id} — ${rec.module.name}`);
        ctx.log.info(`category: ${rec.module.category}`);
        ctx.log.info(rec.module.description);
        ctx.log.table(rec.module.features.map((f) => ({ feature: f.id, kind: f.kind, name: f.name })));
      }
      return 0;
    }
    if (json) {
      process.stdout.write(JSON.stringify(mods.map((m) => ({ id: m.module.id, category: m.module.category, name: m.module.name, features: m.featureCount })), null, 2) + '\n');
      return 0;
    }
    ctx.log.table(mods.map((m) => ({ id: m.module.id, category: m.module.category, features: m.featureCount, name: m.module.name })));
    ctx.log.info(`${mods.length} modules, ${ctx.app.registry.features.length} features`);
    return 0;
  },
};

export const featuresCommand: CommandSpec = {
  name: 'features',
  summary: 'Inspect the feature catalog: list | count | search <query>.',
  usage: 'ta features [list|count|search <q>] [--category <cat>] [--json]',
  run: async (args: ParsedArgs, ctx: CliContext) => {
    const sub = args.positionals[0] ?? 'list';
    const category = typeof args.flags.category === 'string' ? args.flags.category : null;
    const json = args.flags.json === true;
    let feats = ctx.app.registry.features;
    if (category) feats = feats.filter((f) => f.category === category);
    if (sub === 'count') {
      if (json) process.stdout.write(JSON.stringify({ features: feats.length, modules: ctx.app.registry.modules.length }) + '\n');
      else ctx.log.info(`features: ${feats.length} across ${ctx.app.registry.modules.length} modules`);
      return 0;
    }
    if (sub === 'search') {
      const q = args.positionals.slice(1).join(' ');
      if (!q) { ctx.log.error('search requires a query'); return 2; }
      const hits = ctx.app.registry.search(q);
      ctx.log.table(hits.map((h) => ({ feature: h.feature.id, module: h.moduleName, name: h.feature.name })));
      return 0;
    }
    if (json) {
      process.stdout.write(JSON.stringify(feats.map((f) => ({ id: f.feature.id, module: f.moduleId, category: f.category, name: f.feature.name, kind: f.feature.kind })), null, 2) + '\n');
      return 0;
    }
    ctx.log.table(feats.slice(0, 400).map((f) => ({ feature: f.feature.id, module: f.moduleId, kind: f.feature.kind, name: f.feature.name })));
    if (feats.length > 400) ctx.log.info(`… ${feats.length - 400} more (use --json or search)`);
    ctx.log.info(`total: ${feats.length} features`);
    return 0;
  },
};
