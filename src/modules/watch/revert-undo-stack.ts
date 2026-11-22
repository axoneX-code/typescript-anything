import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { readJson, writeJson } from '../../util.js';

/**
 * revert-undo-stack — the `ta undo` command: pops the newest entry from
 * .ta/revert-log.json and deletes the generated out files it listed
 * (missing files are tolerated and counted), the `ta revert` equivalent for
 * the last port alone; --list shows the whole stack.
 */

interface RawEntry { ts?: unknown; files?: unknown; transforms?: unknown }

const undoCommand: CommandSpec = {
  name: 'undo',
  summary: 'Undo the last port: delete the generated out files from the newest revert-log entry, pop it, and tolerate already-missing files.',
  usage: 'ta undo [--list] [--dry-run]',
  run: async (args, ctx: CliContext) => {
    const logFile = path.join(ctx.config.artifactsDir, 'revert-log.json');
    const rows: unknown = await readJson(logFile);
    const entries = Array.isArray(rows) ? (rows as RawEntry[]) : [];

    // list-stack: show the whole undo stack, oldest (1) → newest
    if (args.flags.list === true) {
      if (entries.length === 0) {
        ctx.log.error(`revert stack is empty — no ${logFile} entries (run \`ta port\` first)`);
        return 2;
      }
      ctx.log.table(entries.map((e, i) => ({
        depth: String(i + 1),
        ts: String(e.ts ?? 'unknown'),
        files: String(Array.isArray(e.files) ? e.files.length : 0),
        transforms: String(Array.isArray(e.transforms) ? e.transforms.length : 0),
      })));
      ctx.log.info(`undo stack: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} — \`ta undo\` pops depth ${entries.length} (the newest)`);
      return 0;
    }

    if (entries.length === 0) {
      ctx.log.error(`no ${logFile} — nothing to undo (run \`ta port\` first)`);
      return 2;
    }

    const dryRun = args.flags['dry-run'] === true;
    const entry = entries[entries.length - 1]!;               // pop-last
    const files = Array.isArray(entry.files) ? entry.files : [];

    let removed = 0;
    let missing = 0;
    for (const raw of files) {
      const f = raw as { out?: unknown };
      if (!f || typeof f !== 'object' || typeof f.out !== 'string' || f.out.length === 0) continue;
      const abs = path.resolve(ctx.config.root, f.out);
      const exists = await fsp.stat(abs).then(() => true, () => false);
      if (exists) {                                            // delete-outs
        if (!dryRun) await fsp.rm(abs, { force: true });
        removed++;
        ctx.log.info(`${dryRun ? '[dry-run] ' : ''}removed ${f.out}`);
      } else {                                                 // missing-tolerant
        missing++;
        ctx.log.warn(`already gone (missing-tolerant): ${f.out}`);
      }
    }

    if (!dryRun) {
      await writeJson(logFile, entries.slice(0, -1));          // pop the entry
      // prune the spent port manifest so a stale one cannot confuse `ta revert`
      await fsp.rm(path.join(ctx.config.artifactsDir, 'port-manifest.json'), { force: true }).catch(() => undefined);
    }

    ctx.log.table([
      { entry: String(entry.ts ?? 'unknown'), removed: String(removed), missing: String(missing), remaining: String(entries.length - 1) },
    ]);
    ctx.log.info(`${dryRun ? '[dry-run] ' : ''}undo complete: ${removed} generated file(s) removed, ${missing} already missing — original sources untouched`);
    return 0;
  },
};

const m: Module = {
  id: 'revert-undo-stack',
  name: 'Undo Stack',
  category: 'watch',
  description: 'The `ta undo` command pops the newest .ta/revert-log.json entry and deletes its generated out files (missing-tolerant), the `ta revert` equivalent for the last port; --list shows the stack.',
  keywords: ['undo', 'revert', 'stack', 'pop', 'cleanup'],
  features: [
    { id: 'revert-undo-stack:pop-last', name: 'Pop last', description: 'The newest journal entry is removed from .ta/revert-log.json once its outputs are handled, leaving older ports undoable.', kind: 'command' },
    { id: 'revert-undo-stack:delete-outs', name: 'Delete outputs', description: 'Every out file recorded by the port entry is fs.rm-ed; the spent port-manifest.json is pruned so `ta revert` cannot replay a stale list.', kind: 'command' },
    { id: 'revert-undo-stack:list-stack', name: 'List stack', description: '--list prints the full undo stack with depth, timestamp, and file/transform counts, newest flagged as the next pop.', kind: 'command' },
    { id: 'revert-undo-stack:missing-tolerant', name: 'Missing tolerant', description: 'Out files that are already gone are counted and warned about instead of failing the undo.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(undoCommand);
  },
};

export default m;
