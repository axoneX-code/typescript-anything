import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext } from '../types.js';
import { readJson } from '../util.js';
import { stripMarkerBlocks } from '../markers.js';

/**
 * The kill switch: revert everything `ta port` did.
 * Core porting is non-destructive (new .ts files + markers), so revert =
 * delete generated outputs listed in .ta/port-manifest.json and strip any
 * markers that leaked into sources. --dry-run previews the actions.
 */
export const revertCommand: CommandSpec = {
  name: 'revert',
  summary: 'Revert the port: remove generated files / strip marker blocks (byte-exact).',
  usage: 'ta revert [--dry-run] [--file <path>] [--marker <id>]',
  run: async (args, ctx: CliContext) => {
    const dryRun = args.flags['dry-run'] === true;
    const singleFile = typeof args.flags.file === 'string' ? String(args.flags.file) : null;
    const onlyMarker = typeof args.flags.marker === 'string' ? String(args.flags.marker) : undefined;

    if (singleFile) {
      // strip markers from one file, in place
      const abs = path.resolve(ctx.config.root, singleFile);
      const text = await fsp.readFile(abs, 'utf8').catch(() => null);
      if (text === null) { ctx.log.error(`cannot read ${singleFile}`); return 1; }
      const { text: stripped, removed } = stripMarkerBlocks(text, onlyMarker);
      if (!removed) { ctx.log.info('no marker blocks found'); return 0; }
      if (!dryRun) await fsp.writeFile(abs, stripped, 'utf8');
      ctx.log.info(`${dryRun ? '[dry-run] ' : ''}${singleFile}: removed ${removed} marker block(s)`);
      return 0;
    }

    const manifest = await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'));
    const files = (manifest?.files ?? []) as Array<{ src: string; out: string }>;
    if (!files.length) { ctx.log.error('no port-manifest.json — nothing to revert'); return 2; }

    let actions = 0;
    for (const f of files) {
      const outAbs = path.resolve(ctx.config.root, f.out);
      const exists = await fsp.stat(outAbs).then(() => true, () => false);
      if (exists) {
        if (!dryRun) await fsp.rm(outAbs);
        actions++;
        ctx.log.info(`${dryRun ? '[dry-run] ' : ''}removed ${f.out}`);
      }
    }
    // clean empty dirs under out roots
    if (!dryRun) {
      const dirs = new Set(files.map((f) => path.dirname(path.resolve(ctx.config.root, f.out))));
      for (const d of dirs) {
        try {
          const entries = await fsp.readdir(d);
          if (!entries.length) await fsp.rmdir(d);
        } catch { /* not empty or gone */ }
      }
      await fsp.rm(path.join(ctx.config.artifactsDir, 'port-manifest.json')).catch(() => undefined);
    }
    ctx.log.info(`${dryRun ? '[dry-run] ' : ''}revert complete: ${actions} generated file(s) removed — original sources untouched`);
    return 0;
  },
};
