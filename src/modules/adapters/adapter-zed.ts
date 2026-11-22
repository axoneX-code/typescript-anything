import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * adapter-zed — `ta zed` emits Zed workspace config: `.zed/rules/*.md`
 * assistant rules, a `.zed/tasks.json` task set for the pipeline commands,
 * and `.zed/settings.json` language settings — all resolved and printed as
 * absolute paths under the project root.
 */

interface Emit { rel: string; text: string }

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

function rulesMd(): string {
  return [
    '## typescript-anything pipeline rules',
    '',
    '- A port is done only when `npx ta replay && npx ta diff` reports zero divergent and zero error cases.',
    '- `npx ta gate` must be green before a merge; never soften or skip a failing check.',
    '- Infer types from recorded evidence (`ta port`), never guess them to fit a hunch.',
    '- `>>> / <<< typescript-anything` marker blocks are machine-managed; edit around them, never inside.',
    '',
  ].join('\n');
}

function tasksJson(): string {
  return JSON.stringify(
    [
      { label: 'ta gate', command: 'npx', args: ['ta', 'gate'], cwd: '$ZED_WORKTREE_ROOT', use_new_terminal: true, allow_concurrent_runs: false, reveal: 'always' },
      { label: 'ta replay + diff', command: 'npx', args: ['ta', 'replay'], cwd: '$ZED_WORKTREE_ROOT', use_new_terminal: true, reveal: 'always', tags: ['ta-parity'] },
      { label: 'ta report', command: 'npx', args: ['ta', 'report'], cwd: '$ZED_WORKTREE_ROOT', use_new_terminal: true, reveal: 'always', tags: ['ta-report'] },
    ],
    null,
    2,
  ) + '\n';
}

function settingsJson(): string {
  return JSON.stringify(
    {
      languages: { TypeScript: { format_on_save: 'on', tab_size: 2, code_actions: { 'source.organizeImports': true } } },
      file_types: { 'TOML': ['devcontainer.json'] },
    },
    null,
    2,
  ) + '\n';
}

function targets(root: string): Emit[] {
  return [
    { rel: path.join('.zed', 'rules', 'ta-pipeline.md'), text: rulesMd() },
    { rel: path.join('.zed', 'tasks.json'), text: tasksJson() },
    { rel: path.join('.zed', 'settings.json'), text: settingsJson() },
  ];
}

const zedCommand: CommandSpec = {
  name: 'zed',
  summary: 'Write .zed rules, tasks and settings for the typescript-anything pipeline.',
  description:
    'Emits a Zed workspace: .zed/rules/ta-pipeline.md (assistant rules for the gate/parity workflow), .zed/tasks.json (ta gate / ta replay / ta report tasks run from $ZED_WORKTREE_ROOT), and .zed/settings.json (TS format-on-save with organize-imports). Existing files are skipped unless --force; --list only prints resolved paths.',
  usage: 'ta zed [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const files = targets(root);
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(files.map((f) => ({ path: path.join(root, f.rel), bytes: String(f.text.length) })));
      return 0;
    }
    let written = 0;
    for (const f of files) {
      const abs = path.join(root, f.rel);
      if (!abs.startsWith(root + path.sep)) { ctx.log.error(`refusing out-of-root path ${f.rel}`); return 2; }
      if (!force && (await exists(abs))) { ctx.log.info(`zed: skip ${f.rel} (exists; pass --force)`); continue; }
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, f.text, 'utf8');
      ctx.log.info(`zed: write ${f.rel} -> ${abs}`);
      written++;
    }
    ctx.log.info(`zed: ${written}/${files.length} file(s) under .zed/ (rules + tasks + settings)`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-zed',
  name: 'Zed Adapter',
  category: 'adapters',
  description: 'Emits a Zed workspace (ta zed): assistant rules for the pipeline gates, task definitions that run the pipeline commands from the worktree root, and TypeScript format-on-save settings.',
  keywords: ['zed', 'editor', 'rules', 'tasks', 'settings'],
  features: [
    { id: 'adapter-zed:rules-emit', name: 'Rules emit', description: 'Writes .zed/rules/ta-pipeline.md with the hard pipeline rules (zero divergences, green gate, protected markers); existing rules are skipped without --force.', kind: 'command' },
    { id: 'adapter-zed:tasks-emit', name: 'Tasks emit', description: '.zed/tasks.json defines ta gate, ta replay and ta report tasks with cwd $ZED_WORKTREE_ROOT, reveal always, and concurrent runs disabled.', kind: 'command' },
    { id: 'adapter-zed:settings-emit', name: 'Settings emit', description: '.zed/settings.json turns TypeScript format-on-save on with organize-imports code actions and a 2-space tab size.', kind: 'command' },
    { id: 'adapter-zed:root-paths', name: 'Root paths', description: 'Every emit target is resolved against the project root, refused when it escapes the root, and the absolute path is printed in the log and --list table.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(zedCommand); } catch (err) { ctx.log.warn(`adapter-zed: registration failed: ${String(err)}`); }
  },
};

export default m;
