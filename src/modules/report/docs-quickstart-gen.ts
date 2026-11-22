import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { atomicWrite, nowIso } from '../../util.js';

/** Core command catalog (kept in sync with src/cli.ts usage text). */
const CORE_COMMANDS: Array<{ name: string; summary: string }> = [
  { name: 'init', summary: 'Create ta.config.json with sensible defaults' },
  { name: 'analyze', summary: 'Inventory the project (files, JS vs TS, exports, findings)' },
  { name: 'record', summary: 'Record runtime evidence (cases.jsonl) from the ORIGINAL code' },
  { name: 'port', summary: 'Port JS sources toward TS (evidence types + reversible markers)' },
  { name: 'replay', summary: 'Re-run recorded cases against the PORTED code' },
  { name: 'diff', summary: 'Compare original vs ported outputs — THE proof step' },
  { name: 'gate', summary: 'Quality gate: parity + markers + size + typecheck + tests' },
  { name: 'bench', summary: 'Benchmark original vs ported (p50/p95/p99 + memory)' },
  { name: 'fuzz', summary: 'Adversarial input barrage from all corpora' },
  { name: 'shadow', summary: 'Run both implementations live on the same inputs' },
  { name: 'report', summary: 'Aggregate artifacts into REPORT.md / REPORT.html' },
  { name: 'watch', summary: 'Watch sources and re-verify on change' },
  { name: 'revert', summary: 'Kill switch: byte-exact undo of the port' },
  { name: 'doctor', summary: 'Self-audit: environment, registry, codecs, diff sanity' },
  { name: 'ci', summary: 'CI mode with GitHub annotations' },
  { name: 'modules', summary: 'Inspect the module registry (list/count/info)' },
  { name: 'features', summary: 'Inspect the feature catalog (list/count/search)' },
  { name: 'version', summary: 'Print version' },
];

function quickstartMarkdown(ctx: CliContext): string {
  const registry = ctx.app.registry;
  const modules = registry.modules.length;
  const features = registry.features.length;
  const categories = registry.categories.filter((c) => c.count > 0);
  const categoryCount = categories.length;
  const extra = ctx.app.plugins.commands.length;

  const lines: string[] = [];
  lines.push('# typescript-anything — quickstart');
  lines.push('');
  lines.push(`Generated \`ta quickstart\` on ${nowIso()} from the **live registry**: this build ships **${modules} modules** and **${features} features** across **${categoryCount} categories**${extra ? `, plus ${extra} module-provided command(s)` : ''}. The numbers below are always accurate for the running binary — regenerate after adding modules.`);
  lines.push('');
  lines.push('## The five-step proof loop');
  lines.push('');
  lines.push('```bash');
  lines.push('ta init          # 1. write ta.config.json');
  lines.push('ta record        # 2. capture runtime evidence from the ORIGINAL JS');
  lines.push('ta port          # 3. port sources to TS behind reversible markers');
  lines.push('ta replay        # 4. re-run every recorded case against the port');
  lines.push('ta diff          # 5. compare outputs — parity proven when 0 divergences');
  lines.push('ta gate          #    quality gate (parity, markers, size, typecheck)');
  lines.push('ta revert        #    kill switch: byte-exact undo');
  lines.push('```');
  lines.push('');
  lines.push('## Core commands');
  lines.push('');
  lines.push('| command | summary |');
  lines.push('| --- | --- |');
  for (const c of CORE_COMMANDS) lines.push(`| \`ta ${c.name}\` | ${c.summary} |`);
  lines.push('');
  lines.push('## Module categories (live)');
  lines.push('');
  lines.push('| category | modules | features |');
  lines.push('| --- | --- | --- |');
  for (const c of categories) lines.push(`| ${c.name} | ${c.count} | ${c.features} |`);
  lines.push(`| **total** | **${modules}** | **${features}** |`);
  lines.push('');
  lines.push('_Numbers pulled from the in-process registry at generation time — `ta modules count` and `ta features count` print the same values._');
  lines.push('');
  return lines.join('\n');
}

const quickstartCommand: CommandSpec = {
  name: 'quickstart',
  summary: 'Generate docs/QUICKSTART.md from the live registry — accurate command list, counts, and category table.',
  description:
    'Renders the quickstart from the running binary itself: the core command table (embedded), the five-step proof loop, and the module/feature counts plus per-category table read live from ctx.app.registry — the numbers can never go stale.',
  usage: 'ta quickstart',
  run: async (_args, ctx: CliContext) => {
    const out = path.join(ctx.config.root, 'docs', 'QUICKSTART.md');
    await atomicWrite(out, quickstartMarkdown(ctx));
    ctx.log.info(
      `docs/QUICKSTART.md written — ${ctx.app.registry.modules.length} modules, ${ctx.app.registry.features.length} features, ` +
        `${CORE_COMMANDS.length} core commands`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'docs-quickstart-gen',
  name: 'Quickstart Generator',
  category: 'report',
  description: 'Generates docs/QUICKSTART.md from the live registry: core command table, five-step proof loop, and always-accurate module/feature/category counts.',
  keywords: ['docs', 'quickstart', 'documentation', 'markdown', 'onboarding'],
  features: [
    { id: 'docs-quickstart-gen:live-counts', name: 'Live counts', description: 'Module, feature, and category totals are read from ctx.app.registry at generation time, so the published numbers always match the running binary.', kind: 'generator' },
    { id: 'docs-quickstart-gen:category-table', name: 'Category table', description: 'A per-category modules/features table (only non-empty categories) plus a bold total row rendered from registry.categories.', kind: 'generator' },
    { id: 'docs-quickstart-gen:command-list', name: 'Command list', description: 'The core command table (18 entries, name + summary) is embedded in the module — stable like the CLI usage text — alongside module-provided command counts.', kind: 'generator' },
    { id: 'docs-quickstart-gen:md-emit', name: 'Markdown emit', description: 'ta quickstart atomically writes docs/QUICKSTART.md (created on first run) including the five-step proof loop snippet and a generation timestamp.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(quickstartCommand);
  },
};

export default m;
