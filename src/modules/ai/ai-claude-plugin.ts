import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-claude-plugin — `ta plugin` scaffolds the Claude Code plugin surface:
 * a .claude-plugin/plugin.json manifest, slash-command files under
 * .claude/commands/, and a skills directory with SKILL.md scaffolds.
 * Existing files are never overwritten without --force.
 */

interface Emit { rel: string; text: string }

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

async function emitFile(root: string, e: Emit, force: boolean, log: (msg: string) => void): Promise<boolean> {
  const abs = path.join(root, e.rel);
  if (!force && (await exists(abs))) {
    log(`skip ${e.rel} (exists; pass --force)`);
    return false;
  }
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, e.text, 'utf8');
  log(`write ${e.rel}`);
  return true;
}

function slashCommand(name: string, description: string, body: string[]): string {
  return [
    '---',
    `description: ${description}`,
    '---',
    '',
    ...body,
    '',
  ].join('\n');
}

/** The full plugin surface emitted by `ta plugin` (idempotent, force-aware). */
function pluginFiles(): Emit[] {
  const manifest = {
    name: 'typescript-anything',
    description: 'Proof-not-vibes JS→TS porting: record runtime evidence, port with reversible markers, replay to verify.',
    version: '1.0.0',
  };
  const gateCmd = slashCommand('ta gate', 'Run the evidence gate (typecheck, tests, size, replay diff).', [
    'Run the pipeline gate from the repository root:',
    '',
    '```bash',
    'npx ta gate',
    '```',
    '',
    'Report every failed check verbatim; do not soften a red gate.',
  ]);
  const diffCmd = slashCommand('ta diff', 'Replay recorded cases against the ported code and report divergences.', [
    'Run:',
    '',
    '```bash',
    'npx ta record && npx ta replay && npx ta diff',
    '```',
    '',
    'If divergences exist, triage with `npx ta analyze` before touching types.',
  ]);
  const portCmd = slashCommand('ta port', 'Port JS sources toward TS with evidence types and reversible markers.', [
    'Run:',
    '',
    '```bash',
    'npx ta suggest            # pick the next unit by risk/effort',
    'npx ta agents --unit X    # mint the token-budgeted task envelope',
    'npx ta port',
    '```',
    '',
    'Never remove the `>>> / <<< typescript-anything` marker blocks.',
  ]);
  const skill = [
    '---',
    'name: ta-port',
    'description: Port a JS unit to TypeScript using recorded runtime evidence — record, port, replay, diff, gate.',
    '---',
    '',
    '# Porting a unit with proof',
    '',
    '1. **Record**: `npx ta record` — runtime cases become the ground truth.',
    '2. **Plan**: `npx ta suggest` ranks units; `npx ta agents` mints the envelope with budget and output contract.',
    '3. **Port**: `npx ta port` writes types from evidence inside reversible marker blocks.',
    '4. **Verify**: `npx ta replay && npx ta diff` — zero divergences or it is not done.',
    '5. **Gate**: `npx ta gate` must be green.',
    '',
    'Rules: no `any` where evidence exists; no `@ts-ignore`; cite case ids in every claim.',
    '',
  ].join('\n');
  return [
    { rel: path.join('.claude-plugin', 'plugin.json'), text: JSON.stringify(manifest, null, 2) + '\n' },
    { rel: path.join('.claude', 'commands', 'ta-gate.md'), text: gateCmd },
    { rel: path.join('.claude', 'commands', 'ta-diff.md'), text: diffCmd },
    { rel: path.join('.claude', 'commands', 'ta-port.md'), text: portCmd },
    { rel: path.join('.claude', 'skills', 'ta-port', 'SKILL.md'), text: skill },
  ];
}

const pluginCommand: CommandSpec = {
  name: 'plugin',
  summary: 'Scaffold the Claude Code plugin: .claude-plugin manifest, slash commands, and a skills directory.',
  description:
    'Emits .claude-plugin/plugin.json, three slash commands under .claude/commands/ (ta-gate, ta-diff, ta-port), and the .claude/skills/ta-port/SKILL.md scaffold. --list prints the planned paths; existing files are skipped unless --force.',
  usage: 'ta plugin [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const files = pluginFiles();
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(files.map((f) => ({ path: f.rel, bytes: String(f.text.length) })));
      return 0;
    }
    let written = 0;
    for (const f of files) {
      if (await emitFile(ctx.config.root, f, force, (msg) => { ctx.log.info(`plugin: ${msg}`); })) written++;
    }
    ctx.log.info(`plugin: ${written}/${files.length} file(s) written under ${ctx.config.root} (manifest, commands, skills scaffold)`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-claude-plugin',
  name: 'Claude Plugin',
  category: 'ai',
  description:
    'Scaffolds the Claude Code plugin surface (ta plugin): the .claude-plugin manifest, ta-gate/ta-diff/ta-port slash commands, and a skills directory with a SKILL.md that encodes the evidence-first porting loop.',
  keywords: ['claude', 'plugin', 'manifest', 'commands', 'skills', 'scaffold'],
  features: [
    { id: 'ai-claude-plugin:manifest-emit', name: 'Manifest emit', description: 'Writes .claude-plugin/plugin.json with name, description, and version — the minimal valid Claude plugin manifest.', kind: 'generator' },
    { id: 'ai-claude-plugin:commands-emit', name: 'Commands emit', description: 'Writes three front-matter slash commands (.claude/commands/ta-gate.md, ta-diff.md, ta-port.md), each embedding the exact shell command and reporting rules.', kind: 'generator' },
    { id: 'ai-claude-plugin:skills-scaffold', name: 'Skills scaffold', description: 'Writes .claude/skills/ta-port/SKILL.md: the five-step record→plan→port→verify→gate loop plus the no-any/no-ts-ignore rules.', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(pluginCommand);
    } catch (err) {
      ctx.log.warn(`ai-claude-plugin: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
