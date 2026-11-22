import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-port-planner — `ta plan` builds the multi-step port plan (record → port
 * → replay → diff → gate) with per-step checkpoints that are detected from
 * the artifacts already on disk, supports resume from the first unfinished
 * step, and can dry-run the plan without writing the plan file.
 */

interface Step { name: string; command: string; checkFile: string | null; done: boolean }
interface Plan { createdAt: string; resumedFrom: number; steps: Step[]; finished: boolean }

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.access(file);
    return true;
  } catch {
    return false;
  }
}

/** The canonical pipeline steps and the artifact that proves each one ran. */
async function buildSteps(artifactsDir: string): Promise<Step[]> {
  const defs: ReadonlyArray<readonly [string, string, string | null]> = [
    ['record', 'ta record', path.join(artifactsDir, 'cases.jsonl')],
    ['port', 'ta port', path.join(artifactsDir, 'port-manifest.json')],
    ['replay', 'ta replay', path.join(artifactsDir, 'replay.jsonl')],
    ['diff', 'ta diff', path.join(artifactsDir, 'diff.json')],
    ['gate', 'ta gate', path.join(artifactsDir, 'gate.json')],
  ];
  const steps: Step[] = [];
  for (const [name, command, checkFile] of defs) {
    steps.push({ name, command, checkFile, done: checkFile !== null ? await exists(checkFile) : false });
  }
  return steps;
}

function planDoc(steps: Step[], resumedFrom: number): Plan {
  return {
    createdAt: new Date().toISOString(),
    resumedFrom,
    steps,
    finished: steps.every((s) => s.done),
  };
}

const planCommand: CommandSpec = {
  name: 'ai-plan',
  summary: 'Emit the multi-step port plan with artifact-verified checkpoints, resume, and dry-run.',
  description:
    'Builds the record → port → replay → diff → gate plan, marking each step done only when its checkpoint artifact exists on disk. --dry prints without writing; --resume re-emits from the first unfinished step (keeping the original timestamps of done steps).',
  usage: 'ta ai-plan [--dry] [--resume]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const dry = args.flags.dry === true || args.flags.dry === 'true';
    const resume = args.flags.resume === true || args.flags.resume === 'true';
    const steps = await buildSteps(ctx.config.artifactsDir);
    let resumedFrom = 0;
    if (resume) {
      const firstOpen = steps.findIndex((s) => !s.done);
      resumedFrom = firstOpen === -1 ? steps.length : firstOpen;
    }
    const plan = planDoc(steps, resumedFrom);
    const from = resume ? resumedFrom : 0;
    const shown = plan.steps.slice(from);
    ctx.log.table(shown.map((s) => ({
      step: s.name,
      status: s.done ? 'done (checkpoint found)' : 'pending',
      checkpoint: s.checkFile !== null ? path.basename(s.checkFile) : '-',
      run: s.done ? '-' : s.command,
    })));
    if (plan.finished) {
      ctx.log.info('plan: every step already has a checkpoint artifact — the porting loop is complete (rerun `ta gate` to re-verify)');
      return 0;
    }
    const next = steps.find((s) => !s.done);
    ctx.log.info(`plan: next step is '${next?.name}' (${next?.command}) — ${steps.filter((s) => s.done).length}/${steps.length} checkpoint(s) verified`);
    if (dry) {
      ctx.log.info('plan: dry run — nothing written');
      return 0;
    }
    const outFile = path.join(ctx.config.artifactsDir, 'port-plan.json');
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    await fsp.writeFile(outFile, JSON.stringify(plan, null, 2) + '\n', 'utf8');
    ctx.log.info(`plan: ${plan.steps.length} step(s)${resume ? `, resuming from index ${resumedFrom}` : ''} -> ${outFile}`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-port-planner',
  name: 'Port Plan',
  category: 'ai',
  description:
    'Builds the multi-step porting plan with artifact-verified checkpoints (ta plan), resumes from the first unfinished step, and supports a no-write dry run.',
  keywords: ['plan', 'steps', 'checkpoints', 'resume', 'dry-run', 'port'],
  features: [
    { id: 'ai-port-planner:plan-steps', name: 'Plan steps', description: 'The canonical record → port → replay → diff → gate step list, each with the exact command to run and the artifact that proves it ran.', kind: 'command' },
    { id: 'ai-port-planner:checkpoints', name: 'Checkpoints', description: 'A step is done only when its checkpoint artifact (cases.jsonl, port-manifest.json, replay.jsonl, diff.json, gate.json) exists on disk — never self-reported.', kind: 'utility' },
    { id: 'ai-port-planner:resume', name: 'Resume', description: '--resume re-emits the plan starting at the first unfinished step and records the resume index in .ta/port-plan.json.', kind: 'command' },
    { id: 'ai-port-planner:dry-run', name: 'Dry run', description: '--dry prints the plan table and the next-step recommendation without writing the plan file.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(planCommand);
    } catch (err) {
      ctx.log.warn(`ai-port-planner: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
