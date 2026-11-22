import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { nowIso, walkFiles, writeJson } from '../../util.js';

/**
 * port-migration-modes — the `ta modes` command: prints the three
 * migration modes (types-only | skeleton | full) with what each transform
 * set does, recommends a sequence, and writes .ta/migration-plan.json with
 * a per-file suggested mode driven by the size heuristic (<2KB full,
 * <8KB skeleton, else types-only).
 */
const MODES = [
  {
    mode: 'types-only',
    runs: 'core transforms only: port:header + port:types evidence type aliases',
    use: 'large or risky files — zero behavior change, types land for review',
  },
  {
    mode: 'skeleton',
    runs: 'core + every registered port module transform: jsdoc evidence, inferred arg/result types, interface sketches, tuples, enum candidates, stub signatures, strictness policy',
    use: 'staging step — signatures and analysis visible while bodies stay JS',
  },
  {
    mode: 'full',
    runs: 'core + every registered port module transform (same set as skeleton; the whole-file provenance wrapper and all analysis markers are applied)',
    use: 'end state once replay+diff are green; revert is the kill switch',
  },
] as const;

const SEQUENCE = [
  'ta analyze',
  'ta record',
  'ta port --mode types-only',
  'ta replay && ta diff',
  'ta port --mode skeleton',
  'ta replay && ta diff',
  'ta port --mode full',
  'ta gate',
  'swap in the .ts outputs (ta revert = kill switch)',
];

const FULL_BELOW = 2048;
const SKELETON_BELOW = 8192;

const modesCommand: CommandSpec = {
  name: 'modes',
  summary: 'Print the three migration modes and write .ta/migration-plan.json with a per-file suggested mode.',
  description:
    'Lists types-only / skeleton / full with the transforms each mode runs and when to use it, prints the recommended pipeline sequence, and sizes every JS file under the entry to suggest a mode (size heuristic: <2KB full, <8KB skeleton, else types-only).',
  usage: 'ta modes [--entry <dir>]',
  run: async (args, ctx: CliContext) => {
    for (const md of MODES) {
      ctx.log.info(`${md.mode}: ${md.runs}`);
      ctx.log.info(`  use when: ${md.use}`);
    }
    ctx.log.info(`recommended sequence: ${SEQUENCE.join(' -> ')}`);

    const entryFlag = typeof args.flags.entry === 'string' ? args.flags.entry : null;
    const root = entryFlag ? path.resolve(ctx.config.root, entryFlag) : ctx.config.entry;
    const files = await walkFiles(root);
    const js = files.filter((f) => ['js', 'mjs', 'cjs'].includes(f.ext));
    const suggestions = js.map((f) => ({
      file: f.path,
      bytes: f.bytes,
      mode: f.bytes < FULL_BELOW ? 'full' : f.bytes < SKELETON_BELOW ? 'skeleton' : 'types-only',
    })).sort((a, b) => a.file.localeCompare(b.file));
    const counts: { full: number; skeleton: number; 'types-only': number } = { full: 0, skeleton: 0, 'types-only': 0 };
    for (const s of suggestions) counts[s.mode as 'full' | 'skeleton' | 'types-only']++;

    const plan = {
      version: 1,
      generatedAt: nowIso(),
      root,
      heuristic: { fullBelowBytes: FULL_BELOW, skeletonBelowBytes: SKELETON_BELOW, elseMode: 'types-only' },
      modes: MODES.map((md) => ({ mode: md.mode, runs: md.runs, useWhen: md.use })),
      sequence: SEQUENCE,
      counts,
      files: suggestions,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'migration-plan.json'), plan);

    if (!js.length) {
      ctx.log.warn(`no JavaScript files under ${root} — plan written with an empty file list`);
    }
    ctx.log.table([
      { mode: 'full', files: String(counts.full) },
      { mode: 'skeleton', files: String(counts.skeleton) },
      { mode: 'types-only', files: String(counts['types-only']) },
    ]);
    ctx.log.info(
      `migration plan written to ${path.join(ctx.config.artifactsDir, 'migration-plan.json')} — ${js.length} JS file(s) sized by heuristic`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'port-migration-modes',
  name: 'Migration Modes',
  category: 'port',
  description:
    'Registers the `ta modes` command: prints the three migration modes with their transform sets and recommended sequence, and writes .ta/migration-plan.json with per-file suggested modes from the size heuristic.',
  keywords: ['modes', 'migration', 'plan', 'heuristic', 'port'],
  features: [
    { id: 'port-migration-modes:mode-list', name: 'Mode list', description: 'types-only, skeleton, and full are printed with exactly which transforms each mode runs and when to prefer it.', kind: 'command' },
    { id: 'port-migration-modes:per-file-suggest', name: 'Per-file suggest', description: 'Every JS file under the entry dir gets a suggested mode based on its byte size, written into the plan file list.', kind: 'command' },
    { id: 'port-migration-modes:size-heuristic', name: 'Size heuristic', description: 'Files under 2KB suggest full, under 8KB suggest skeleton, and larger files suggest types-only; thresholds are recorded in the plan.', kind: 'command' },
    { id: 'port-migration-modes:plan-write', name: 'Plan write', description: '.ta/migration-plan.json is written with modes, the recommended sequence, per-mode file counts, and the per-file suggestions.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(modesCommand);
  },
};

export default m;
