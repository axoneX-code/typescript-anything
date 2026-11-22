import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-cursor-rules — `ta cursor` emits .cursor/rules/*.mdc rule files for the
 * pipeline: an always-on policy-gates rule (no merge past divergences, no
 * marker surgery) and a TS-scoped rule with the evidence-first typing and
 * paths policy. Existing files are skipped unless --force.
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

function mdc(description: string, globs: string, alwaysApply: boolean, body: string[]): string {
  return [
    '---',
    `description: ${description}`,
    `globs: ${globs}`,
    `alwaysApply: ${alwaysApply ? 'true' : 'false'}`,
    '---',
    '',
    ...body,
    '',
  ].join('\n');
}

const POLICY_GATES = mdc(
  'typescript-anything policy gates — never merge past them',
  'src/**/*.ts,src/**/*.js',
  true,
  [
    '## Policy gates (hard)',
    '',
    '- A change is **done** only when `npx ta replay && npx ta diff` reports 0 divergent and 0 error cases.',
    '- `npx ta gate` must be green before merge; a red gate is never softened or skipped.',
    '- `>>> / <<< typescript-anything` marker blocks are machine-managed: never edit inside them by hand; revert with `npx ta revert` instead.',
    '- Never add `any`, `@ts-ignore`, or `@ts-nocheck` to silence a divergence the evidence can type.',
    '',
    '## Why',
    '',
    'The pipeline is proof, not vibes: recorded cases are the only ground truth for behavior.',
  ],
);

const PATHS_POLICY = mdc(
  'typescript-anything paths and commands policy',
  'src/**/*.ts',
  false,
  [
    '## Paths policy',
    '',
    '- Run every pipeline command from the repository root: `npx ta <command>`.',
    '- Artifacts live under `.ta/` (cases.jsonl, replay.jsonl, diff.json, gate.json, port-manifest.json, port-plan.json) — never edit them by hand; regenerate.',
    '- Ported output goes to the configured `--out` directory or replaces the JS file in place, per `ta port`.',
    '',
    '## Typing policy',
    '',
    '- Infer types from recorded evidence (`ta port`), refine by hand, then re-run `ta diff` — the union of both is the contract.',
    '- Prefer splitting a unit (check `ta suggest`, `ta agents --budget`) over guessing types to fit a token budget.',
  ],
);

function ruleFiles(): Emit[] {
  return [
    { rel: path.join('.cursor', 'rules', 'ta-pipeline.mdc'), text: POLICY_GATES },
    { rel: path.join('.cursor', 'rules', 'ta-types.mdc'), text: PATHS_POLICY },
  ];
}

const cursorCommand: CommandSpec = {
  name: 'cursor',
  summary: 'Emit .cursor/rules/*.mdc rule files for the typescript-anything pipeline.',
  description:
    'Writes two Cursor rule files: ta-pipeline.mdc (always-on policy gates: zero divergences, green gate, protected marker blocks) and ta-types.mdc (paths policy: run from root, never hand-edit .ta/ artifacts, evidence-first typing). --list prints planned paths; --force overwrites.',
  usage: 'ta cursor [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const files = ruleFiles();
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(files.map((f) => ({ path: f.rel, bytes: String(f.text.length) })));
      return 0;
    }
    let written = 0;
    for (const f of files) {
      if (await emitFile(ctx.config.root, f, force, (msg) => { ctx.log.info(`cursor: ${msg}`); })) written++;
    }
    ctx.log.info(`cursor: ${written}/${files.length} rule file(s) written under .cursor/rules/ (policy gates + paths policy)`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-cursor-rules',
  name: 'Cursor Rules',
  category: 'ai',
  description:
    'Emits Cursor rule files for the porting pipeline (ta cursor): always-on policy gates that block merges past replay divergences or red gates, and a paths policy that keeps artifacts machine-managed.',
  keywords: ['cursor', 'rules', 'mdc', 'policy', 'gates', 'editor'],
  features: [
    { id: 'ai-cursor-rules:rules-emit', name: 'Rules emit', description: 'Writes .cursor/rules/ta-pipeline.mdc and ta-types.mdc with proper mdc front-matter (description, globs, alwaysApply); existing files are skipped unless --force.', kind: 'generator' },
    { id: 'ai-cursor-rules:policy-gates', name: 'Policy gates', description: 'The always-on rule encodes the hard gates: 0 divergences, green `ta gate`, untouched marker blocks, no any/ts-ignore to silence evidence.', kind: 'policy' },
    { id: 'ai-cursor-rules:paths-policy', name: 'Paths policy', description: 'The TS-scoped rule pins the paths contract: commands run from the repo root, .ta/ artifacts are regenerated (never hand-edited), and ported output follows `ta port` --out.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(cursorCommand);
    } catch (err) {
      ctx.log.warn(`ai-cursor-rules: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
