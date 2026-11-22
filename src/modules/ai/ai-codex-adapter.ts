import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-codex-adapter — `ta codex` emits the OpenAI Codex-style agent surface:
 * an AGENTS.md at the project root describing the pipeline contract, one
 * task file per recorded unit under .ta/codex/tasks/, and --review mode
 * writing a review checklist that demands replay evidence before approval.
 */

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function recordedUnits(artifactsDir: string): Promise<Array<{ unit: string; cases: number; errors: number }>> {
  let text = '';
  try {
    text = await fsp.readFile(path.join(artifactsDir, 'cases.jsonl'), 'utf8');
  } catch {
    return [];
  }
  const map = new Map<string, { unit: string; cases: number; errors: number }>();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    try {
      const row: unknown = JSON.parse(t);
      if (!isPlainObject(row) || typeof row['unit'] !== 'string') continue;
      const s = map.get(row['unit']) ?? { unit: row['unit'], cases: 0, errors: 0 };
      s.cases++;
      if (row['error'] !== undefined) s.errors++;
      map.set(row['unit'], s);
    } catch {
      // malformed rows contribute no units
    }
  }
  return [...map.values()];
}

async function writeFresh(file: string, text: string, force: boolean, log: (msg: string) => void): Promise<boolean> {
  try {
    await fsp.access(file);
    if (!force) {
      log(`exists, skipped (pass --force): ${file}`);
      return false;
    }
  } catch {
    // not written yet — write below
  }
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, text, 'utf8');
  log(`wrote ${file}`);
  return true;
}

const AGENTS_MD = `# AGENTS.md — typescript-anything porting contract

Work on one unit at a time. Proof, not vibes:

1. \`ta record\` must have recorded runtime cases for the unit before you port it.
2. Port with \`ta port\` — every generated block is wrapped in reversible
   \`>>> / <<< typescript-anything\` marker comments. Keep them balanced.
3. \`ta replay\` then \`ta diff\` must report 0 divergences for the unit.
4. \`ta gate\` must be green before you claim done.
5. No \`any\`, no \`@ts-ignore\`: the recorded evidence already tells you the types.

Task envelopes live in \`.ta/agent-tasks.jsonl\` (see \`ta agents\`); prompts for
porting, critique, triage, and summary live in \`ta prompts\`.
`;

function taskMd(unit: string, cases: number, errors: number): string {
  return [
    `# Task: port \`${unit}\``,
    '',
    `- Evidence: ${cases} recorded case(s), ${errors} threw.`,
    '- Steps: read the cases, port the unit (types from evidence), keep marker blocks balanced.',
    '- Verify: `ta replay` + `ta diff` must be equal for this unit; `ta gate` green.',
    '- Budget: stay inside the envelope budget from .ta/agent-tasks.jsonl.',
    `- Done means: the contract above holds — not that it compiles.`,
    '',
  ].join('\n');
}

const REVIEW_MD = [
  '# Codex review mode',
  '',
  'Approve a ported unit only when every box is checked:',
  '',
  '1. [ ] Every changed file came through `ta port` (marker blocks balanced).',
  '2. [ ] `ta diff` shows 0 divergent and 0 error cases after the change.',
  '3. [ ] `ta gate` is green (typecheck + tests + size gates).',
  '4. [ ] No new `any`, `@ts-ignore`, or `@ts-nocheck` in the diff.',
  '5. [ ] Types cite recorded evidence, not guesses.',
  '',
  'If any box is unchecked the verdict is request-changes with the failing box named.',
  '',
].join('\n');

const codexCommand: CommandSpec = {
  name: 'codex',
  summary: 'Emit AGENTS.md plus per-unit task files for Codex-style agents (--review emits the review checklist).',
  description:
    'Writes AGENTS.md at the project root (pipeline contract: record → port → replay → diff → gate, marker protocol, no-any policy), one task file per recorded unit into .ta/codex/tasks/, and with --review a REVIEW checklist that gates approval on replay evidence. Existing files are skipped unless --force.',
  usage: 'ta codex [--review] [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const list = args.flags.list === true || args.flags.list === 'true';
    const units = await recordedUnits(ctx.config.artifactsDir);
    const tasksDir = path.join(ctx.config.artifactsDir, 'codex', 'tasks');
    const planned = [
      path.join(ctx.config.root, 'AGENTS.md'),
      ...units.map((u) => path.join(tasksDir, `${u.unit.replace(/[^A-Za-z0-9]+/g, '-')}.md`)),
      path.join(ctx.config.artifactsDir, 'codex', 'REVIEW.md'),
    ];
    if (list) {
      ctx.log.table(planned.map((p) => ({ path: path.relative(ctx.config.root, p) })));
      return 0;
    }
    let written = 0;
    const log = (msg: string): void => { ctx.log.info(`codex: ${msg}`); };
    if (await writeFresh(planned[0]!, AGENTS_MD, force, log)) written++;
    for (const u of units) {
      const file = path.join(tasksDir, `${u.unit.replace(/[^A-Za-z0-9]+/g, '-')}.md`);
      if (await writeFresh(file, taskMd(u.unit, u.cases, u.errors), force, log)) written++;
    }
    const review = args.flags.review === true || args.flags.review === 'true';
    if (review) {
      if (await writeFresh(planned[planned.length - 1]!, REVIEW_MD, force, log)) written++;
    }
    if (units.length === 0) {
      ctx.log.warn(`codex: no recorded units under ${ctx.config.artifactsDir} — AGENTS.md still emitted, task files need \`ta record\` first`);
    }
    ctx.log.info(`codex: ${written} of ${planned.length} planned file(s) written (${units.length} unit task file(s), review mode ${review ? 'on' : 'off'})`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-codex-adapter',
  name: 'Codex Adapter',
  category: 'ai',
  description:
    'Emits the Codex-style agent surface: an AGENTS.md porting contract at the root, per-unit task files from recorded evidence, and a review-mode checklist that refuses approval without replay proof.',
  keywords: ['codex', 'agents-md', 'tasks', 'review', 'agent'],
  features: [
    { id: 'ai-codex-adapter:agents-md-emit', name: 'AGENTS.md emit', description: 'Writes the AGENTS.md contract (five-rule pipeline, marker protocol, evidence-over-vibes policy) at the project root; existing files are skipped unless --force.', kind: 'generator' },
    { id: 'ai-codex-adapter:task-files', name: 'Task files', description: 'One .ta/codex/tasks/<unit>.md per recorded unit, carrying evidence counts, steps, verification commands, and the envelope budget pointer.', kind: 'generator' },
    { id: 'ai-codex-adapter:review-mode', name: 'Review mode', description: '--review writes .ta/codex/REVIEW.md: a five-box checklist where any unchecked box forces a request-changes verdict.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(codexCommand);
    } catch (err) {
      ctx.log.warn(`ai-codex-adapter: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
