import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-prompt-library — `ta prompts` renders the curated port/critique/triage/
 * summarize prompt templates used by the AI-agent porting harness. Slots are
 * filled from real recorded evidence (.ta/cases.jsonl); unfilled slots are
 * reported, and the rendered prompt is written under .ta/prompts/.
 */

const SLOT_RE = /\{\{(\w+)\}\}/g;

const TEMPLATES: Record<string, { title: string; body: string }> = {
  port: {
    title: 'Port a unit to TypeScript',
    body: [
      'Port the unit `{{unit}}` from JavaScript to TypeScript.',
      '',
      'Evidence (recorded runtime cases, treat as ground truth):',
      '{{evidence}}',
      '',
      'Token budget for the whole task: {{budget}} tokens. If the port does not',
      'fit, split the work and say so instead of guessing types.',
      '',
      'Output contract: produce (1) the ported source with typed signatures,',
      '(2) the inferred input/output types, (3) notes on anything unverifiable.',
      'Mark every machine-generated block with >>> / <<< marker comments so the',
      'pipeline can verify and revert it. Do not invent behavior: only evidence',
      'from the cases above is proof.',
    ].join('\n'),
  },
  critique: {
    title: 'Critique a ported unit',
    body: [
      'Critique the ported TypeScript for unit `{{unit}}`.',
      '',
      'Evidence used for the port:',
      '{{evidence}}',
      '',
      'Check: every signature is backed by evidence or marked as an assumption;',
      'no `any` where a recorded type exists; marker blocks are balanced; error',
      'paths that appear in the evidence are typed. Budget: {{budget}} tokens.',
      'Return a verdict of approve / comment / request-changes with reasons.',
    ].join('\n'),
  },
  triage: {
    title: 'Triage replay divergences',
    body: [
      'Triage the divergences recorded for unit `{{unit}}`.',
      '',
      'Divergence evidence:',
      '{{evidence}}',
      '',
      'Classify each divergence (shape drift, float tolerance, timeout, error',
      'identity, output divergence), cluster them, and propose the smallest fix',
      'that makes replay equal again. Budget: {{budget}} tokens.',
    ].join('\n'),
  },
  summarize: {
    title: 'Summarize a porting run',
    body: [
      'Summarize the porting run for unit `{{unit}}`.',
      '',
      'Run evidence:',
      '{{evidence}}',
      '',
      'Report: what was ported, what is verified by replay, what remains',
      'divergent, and the next cheapest step that increases proof. Keep the',
      'summary under {{budget}} tokens and cite case ids, not impressions.',
    ].join('\n'),
  },
};

interface Rendered { text: string; unfilled: string[] }

function render(body: string, slots: Record<string, string>): Rendered {
  const unfilled: string[] = [];
  const text = body.replace(SLOT_RE, (_full, name: string) => {
    if (Object.prototype.hasOwnProperty.call(slots, name) && slots[name] !== '') return slots[name];
    unfilled.push(name);
    return `{{${name}}}`;
  });
  return { text, unfilled };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Compact, capped evidence summary for one unit from the recorded cases. */
async function evidenceFor(casesFile: string, unit: string, limit: number): Promise<string> {
  let text = '';
  try {
    text = await fsp.readFile(casesFile, 'utf8');
  } catch {
    return `no recorded cases at ${path.basename(casesFile)} — run \`ta record\` first; the prompt stays evidence-free until then`;
  }
  const rows = text.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  let total = 0;
  let errors = 0;
  const samples: string[] = [];
  for (const line of rows) {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isPlainObject(row) || row['unit'] !== unit) continue;
    total++;
    if (row['error'] !== undefined) errors++;
    if (samples.length < limit) {
      const input = JSON.stringify(row['input'] ?? row['error']) ?? 'null';
      samples.push(`  case ${total}: input ${input.slice(0, 120)}${input.length > 120 ? '…[truncated]' : ''}`);
    }
  }
  if (total === 0) return `unit '${unit}' has no recorded cases — record some before porting`;
  return `${total} case(s), ${errors} threw:\n${samples.join('\n')}`;
}

const promptsCommand: CommandSpec = {
  name: 'ai-prompts',
  summary: 'Render a curated port/critique/triage/summarize prompt with slots filled from recorded evidence.',
  description:
    'Renders one of the four harness prompt templates with {{unit}}/{{evidence}}/{{budget}} slots filled from .ta/cases.jsonl and a token budget, warns about any slot left unfilled, and writes the result to .ta/prompts/<name>.md. --list shows the catalog.',
  usage: 'ta ai-prompts [port|critique|triage|summarize] [--unit <name>] [--budget <tokens>] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(Object.entries(TEMPLATES).map(([name, t]) => ({ template: name, title: t.title })));
      return 0;
    }
    const name = typeof args.positionals[0] === 'string' ? args.positionals[0] : 'port';
    const tpl = TEMPLATES[name];
    if (tpl === undefined) {
      ctx.log.error(`unknown template '${name}' — choose one of: ${Object.keys(TEMPLATES).join(', ')}`);
      return 2;
    }
    const unit = typeof args.flags.unit === 'string' ? String(args.flags.unit) : '';
    const budgetFlag = Number(args.flags.budget);
    const budget = Number.isFinite(budgetFlag) && budgetFlag > 0 ? Math.min(budgetFlag, 120_000) : '12,000';
    const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const evidence = unit === '' ? '(no --unit given — fill this slot with a recorded unit name)' : await evidenceFor(casesFile, unit, 5);
    const slots: Record<string, string> = { unit, evidence, budget: String(budget) };
    const out = render(tpl.body, slots);
    if (out.unfilled.length > 0) {
      ctx.log.warn(`prompts: unfilled slot(s): ${out.unfilled.join(', ')} — pass --unit to fill them from real evidence`);
    }
    const outFile = path.join(ctx.config.artifactsDir, 'prompts', `${name}.md`);
    await fsp.mkdir(path.dirname(outFile), { recursive: true });
    const header = `# ${tpl.title}\n\n<!-- rendered by ta prompts at ${new Date().toISOString()} -->\n\n`;
    await fsp.writeFile(outFile, header + out.text + '\n', 'utf8');
    ctx.log.info(`prompts: rendered '${name}' for unit '${unit || '(none)'}' -> ${outFile}`);
    ctx.log.info(out.text.split('\n').slice(0, 6).join('\n'));
    return 0;
  },
};

const m: Module = {
  id: 'ai-prompt-library',
  name: 'Prompt Library',
  category: 'ai',
  description:
    'Curated port, critique, triage, and summarize prompt templates for the agent porting harness, rendered with variable slots filled from real recorded case evidence.',
  keywords: ['prompt', 'template', 'agent', 'evidence', 'render'],
  features: [
    { id: 'ai-prompt-library:port-prompt', name: 'Port prompt', description: 'The port template demands evidence-backed signatures, a token budget, and marker-block output; every claim must cite recorded cases.', kind: 'command' },
    { id: 'ai-prompt-library:critique-prompt', name: 'Critique prompt', description: 'The critique template asks for an approve/comment/request-changes verdict against the same evidence the port used.', kind: 'command' },
    { id: 'ai-prompt-library:triage-prompt', name: 'Triage prompt', description: 'The triage template classifies divergences (shape drift, float tolerance, timeout, error identity, output divergence) and asks for the smallest fix.', kind: 'command' },
    { id: 'ai-prompt-library:summarize-prompt', name: 'Summarize prompt', description: 'The summarize template caps its own length and requires citing case ids instead of impressions.', kind: 'command' },
    { id: 'ai-prompt-library:slot-render', name: 'Slot render', description: '{{slot}} rendering with explicit unfilled-slot detection — an unfilled slot is warned about, never silently dropped.', kind: 'utility' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(promptsCommand);
    } catch (err) {
      ctx.log.warn(`ai-prompt-library: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
