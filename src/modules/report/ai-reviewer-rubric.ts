import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { atomicWrite } from '../../util.js';

interface Criterion { id: string; name: string; zero: string; five: string }

const CRITERIA: Criterion[] = [
  { id: 'type-coverage', name: 'Type coverage', zero: 'Ports run through `any` / implicit-any everywhere; observed value shapes ignored.', five: 'Every parameter, return, and intermediate has an evidence-derived type; zero stray `any`.' },
  { id: 'any-count', name: 'Any-count', zero: 'Dozens of `any` / `as any` escapes, several per file.', five: 'Zero `any`, `as any`, or `@ts-ignore` — escapes were unnecessary and removed.' },
  { id: 'marker-integrity', name: 'Marker integrity', zero: 'Transforms are unmarked or markers unbalanced; `ta revert` would corrupt files.', five: 'Every transform wrapped in balanced >>> / <<< markers; `ta revert` restores byte-exact originals.' },
  { id: 'case-parity', name: 'Case parity', zero: 'Recorded cases diverge or were never replayed.', five: '`ta diff` reports equal for every recorded case; parity proven, not assumed.' },
  { id: 'size-ratio', name: 'Size ratio', zero: 'Ported output is several times larger than the original (bloat, wrapper noise).', five: 'Size within the gate factor/slack budget; added bytes are types only.' },
  { id: 'export-parity', name: 'Export parity', zero: 'Exports renamed, dropped, or changed kind (fn became const).', five: 'Export surface (names, kinds, default) is identical to the original module.' },
  { id: 'error-parity', name: 'Error parity', zero: 'Errors swallowed, re-worded, or replaced with sentinels.', five: 'Throwing units throw the same error name/message identity on the same inputs.' },
  { id: 'docs', name: 'Docs', zero: 'No JSDoc anywhere; intent of tricky ports is undiscoverable.', five: 'Every non-obvious decision carries a short comment; file headers state what was ported and why.' },
  { id: 'tests', name: 'Tests', zero: 'No tests beyond the recorded evidence; regressions invisible.', five: 'Unit tests cover edge cases surfaced by the record (empty inputs, error paths, unicode).' },
  { id: 'determinism', name: 'Determinism', zero: 'Output depends on environment, time, random seed, or key order.', five: 'Same input, same output, every run — no non-determinism, and tolerance profiles were not loosened to fake it.' },
];

const PASS_MARK = 40;

function rubricMarkdown(): string {
  const lines: string[] = [];
  lines.push('# AI port review rubric');
  lines.push('');
  lines.push(`Score each of the ${CRITERIA.length} criteria **0–5**. Maximum ${CRITERIA.length * 5}. `);
  lines.push(`**Pass mark: ≥ ${PASS_MARK} / ${CRITERIA.length * 5}** (${Math.round((PASS_MARK / (CRITERIA.length * 5)) * 100)}%). A single 0 in marker-integrity, case parity, or error parity fails the review regardless of total.`);
  lines.push('');
  lines.push('| # | criterion | 0 looks like | 5 looks like | score |');
  lines.push('| --- | --- | --- | --- | --- |');
  CRITERIA.forEach((c, i) => {
    lines.push(`| ${i + 1} | **${c.name}** | ${c.zero} | ${c.five} | ☐ |`);
  });
  lines.push(`| | | | **total** | / ${CRITERIA.length * 5} |`);
  lines.push('');
  lines.push('## Scoring sheet');
  lines.push('');
  lines.push('```');
  lines.push(`reviewer:     ______________________`);
  lines.push(`file/unit:    ______________________`);
  lines.push(`date:         ______________________`);
  CRITERIA.forEach((c, i) => {
    lines.push(`${String(i + 1).padStart(2)}. ${c.name.padEnd(18)} [ ] 0  1  2  3  4  5`);
  });
  lines.push('---');
  lines.push(`total: ____ / ${CRITERIA.length * 5}    pass mark: ${PASS_MARK} (>=)    verdict: PASS / FAIL`);
  lines.push('```');
  lines.push('');
  lines.push('_Verdict rule: total ≥ ' + PASS_MARK + ' is a pass, except the three hard gates (marker integrity, case parity, error parity) which must each be ≥ 3._');
  lines.push('');
  return lines.join('\n');
}

const rubricCommand: CommandSpec = {
  name: 'rubric',
  summary: 'Write .ta/rubric.md — a 10-criterion 0–5 scoring template for reviewing AI-ported code.',
  description:
    'Emits the review rubric used to grade AI ports: ten criteria (type coverage, any-count, marker integrity, case parity, size ratio, export parity, error parity, docs, tests, determinism) each scored 0–5 with concrete 0/5 anchor descriptions, a filled-in scoring sheet, and a pass mark of 40 out of 50 with three hard gates that must individually reach 3.',
  usage: 'ta rubric',
  run: async (_args, ctx: CliContext) => {
    const out = path.join(ctx.config.artifactsDir, 'rubric.md');
    await atomicWrite(out, rubricMarkdown());
    ctx.log.info(`.ta/rubric.md written — ${CRITERIA.length} criteria x 0-5, pass mark ${PASS_MARK}/${CRITERIA.length * 5}`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-reviewer-rubric',
  name: 'AI Reviewer Rubric',
  category: 'report',
  description: 'Generates the ten-criterion 0–5 scoring rubric for reviewing AI-ported TypeScript, with anchor descriptions and a 40/50 pass mark.',
  keywords: ['rubric', 'review', 'ai', 'scoring', 'quality', 'audit'],
  features: [
    { id: 'ai-reviewer-rubric:ten-criteria', name: 'Ten criteria', description: 'The rubric covers exactly ten criteria: type coverage, any-count, marker integrity, case parity, size ratio, export parity, error parity, docs, tests, determinism — each with a concrete 0-anchor and 5-anchor description.', kind: 'generator' },
    { id: 'ai-reviewer-rubric:scale-05', name: '0–5 scale', description: 'Every criterion is scored on an integer 0–5 scale rendered as a checklist in both the criteria table and the plain-text scoring sheet.', kind: 'generator' },
    { id: 'ai-reviewer-rubric:passmark-40', name: 'Pass mark 40', description: 'The verdict line computes against a pass mark of 40/50 (80%), with three hard gates (marker integrity, case parity, error parity) that must each score at least 3 regardless of the total.', kind: 'policy' },
    { id: 'ai-reviewer-rubric:template-emit', name: 'Template emit', description: 'ta rubric writes the ready-to-fill template to .ta/rubric.md atomically (criteria table, scoring sheet block, verdict rule).', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(rubricCommand);
  },
};

export default m;
