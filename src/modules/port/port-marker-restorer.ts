import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { stripMarkerBlocks, countMarkers } from '../../markers.js';

/**
 * port-marker-restorer — the `ta unmark` command: strips
 * typescript-anything marker blocks from a file via stripMarkerBlocks and
 * writes the restored file (byte-exact minus markers). Supports a single
 * marker id filter, a dry-run preview, and preserves CRLF bytes everywhere
 * outside the removed blocks.
 */
const unmarkCommand: CommandSpec = {
  name: 'unmark',
  summary: 'Strip marker blocks from a file, restoring it byte-exact minus markers.',
  description:
    'Reads --file <path> relative to the project root, removes marker blocks (all of them, or only --marker <id>), and writes the restored file. Unterminated blocks are left untouched. Single-marker mode verifies the strip is lossless (the engine skip semantics drop content that precedes other blocks) and refuses unless --force. --dry-run reports counts and byte deltas without writing.',
  usage: 'ta unmark --file <path> [--marker <id>] [--dry-run] [--force]',
  run: async (args, ctx: CliContext) => {
    const fileFlag = typeof args.flags.file === 'string'
      ? String(args.flags.file)
      : (args.positionals[0] !== undefined ? String(args.positionals[0]) : null);
    if (!fileFlag) {
      ctx.log.error('unmark requires --file <path>');
      return 2;
    }
    const onlyMarker = typeof args.flags.marker === 'string' ? String(args.flags.marker) : undefined;
    const dryRun = args.flags['dry-run'] === true;
    const force = args.flags.force === true;

    const abs = path.resolve(ctx.config.root, fileFlag);
    const text = await fsp.readFile(abs, 'utf8').catch(() => null);
    if (text === null) {
      ctx.log.error(`cannot read ${fileFlag}`);
      return 1;
    }

    const stats = countMarkers(text);
    for (const u of stats.unbalanced.slice(0, 5)) {
      ctx.log.warn(`unbalanced markers (${u}) — unterminated blocks are left untouched`);
    }

    let stripped: string;
    let removed: number;
    if (onlyMarker) {
      const target = stripMarkerBlocks(text, onlyMarker);
      removed = target.removed;
      stripped = target.text;
      if (removed > 0 && !force) {
        // lossless-guard: stripMarkerBlocks skips other blocks and, with them,
        // any non-marker content preceding those blocks; refuse when that happens
        const restAll = stripMarkerBlocks(stripped);
        const fullAll = stripMarkerBlocks(text);
        if (restAll.text !== fullAll.text) {
          ctx.log.error(
            `--marker '${onlyMarker}' would drop non-marker content between earlier marker blocks (engine skip semantics) — ` +
            `omit --marker to strip all blocks, or re-run with --force to accept the loss`,
          );
          return 1;
        }
      }
    } else {
      const all = stripMarkerBlocks(text);
      stripped = all.text;
      removed = all.removed;
    }
    if (!removed) {
      ctx.log.info(`${fileFlag}: no ${onlyMarker ? `'${onlyMarker}' ` : ''}marker block(s) found (begin=${stats.begin}, end=${stats.end})`);
      return 0;
    }

    const before = Buffer.byteLength(text, 'utf8');
    const after = Buffer.byteLength(stripped, 'utf8');
    ctx.log.table([
      { file: fileFlag, blocks: String(removed), bytesBefore: String(before), bytesAfter: String(after) },
    ]);
    if (!dryRun) {
      await fsp.writeFile(abs, stripped, 'utf8');
    }
    ctx.log.info(
      `${dryRun ? '[dry-run] ' : ''}${fileFlag}: stripped ${removed} marker block(s), ${before - after} byte(s) removed — ` +
      `remaining bytes restored exactly (crlf-restore: line endings outside blocks are preserved byte-for-byte)`,
    );
    if (onlyMarker === 'port-marker-writer:wrapped') {
      ctx.log.warn('stripping the whole-file wrapper removes the wrapped ported content with it (kill-switch semantics)');
    }
    return 0;
  },
};

const m: Module = {
  id: 'port-marker-restorer',
  name: 'Marker Restorer',
  category: 'port',
  description:
    'Registers the `ta unmark` command that strips marker blocks via stripMarkerBlocks, writing a restored file that is byte-exact minus the removed marker blocks, with dry-run and single-marker modes.',
  keywords: ['markers', 'strip', 'restore', 'unmark', 'reversible'],
  features: [
    { id: 'port-marker-restorer:strip-command', name: 'Strip command', description: '`ta unmark --file <path>` removes all marker blocks from the file using the shared stripMarkerBlocks implementation and reports block/byte counts.', kind: 'command' },
    { id: 'port-marker-restorer:dry-run', name: 'Dry run', description: '--dry-run prints the would-be block count and byte delta without writing; unbalanced marker ids are surfaced as warnings.', kind: 'command' },
    { id: 'port-marker-restorer:single-marker', name: 'Single marker', description: '--marker <id> restricts stripping to one marker id with a lossless guard (refuses unless --force when other blocks precede the target); the whole-file wrapper id gets an explicit kill-switch warning.', kind: 'command' },
    { id: 'port-marker-restorer:crlf-restore', name: 'CRLF restore', description: 'Only whole marker blocks are removed; every byte outside them (CRLF line endings included) is written back exactly as read.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(unmarkCommand);
  },
};

export default m;
