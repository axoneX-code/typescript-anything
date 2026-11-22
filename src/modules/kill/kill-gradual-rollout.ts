import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * kill-gradual-rollout — `ta rollout` rolls a unit out to a percentage of
 * hash-derived cohorts instead of all-or-nothing. Cohort buckets come from a
 * stable sha256(unit:cohortKey) hash; stepping schedules persist under
 * .ta/rollout/<unit>.json and auto-hold while `ta diff` still reports
 * divergence for that unit.
 */

interface RolloutStep {
  step: number;
  percent: number;
  status: 'pending' | 'active' | 'done' | 'held';
}

interface RolloutFile {
  version: number;
  unit: string;
  createdAt: string;
  currentIndex: number;
  steps: RolloutStep[];
}

const BUCKET_SPACE = 10_000; // buckets per 100% — percent 10 => buckets < 1000

function rolloutPath(ctx: CliContext, unit: string): string {
  return path.join(ctx.config.artifactsDir, 'rollout', `${unit}.json`);
}

function cohortBucket(unit: string, cohortKey: string): number {
  const hex = createHash('sha256').update(`${unit}:${cohortKey}`).digest('hex').slice(0, 8);
  return Number.parseInt(hex, 16) % BUCKET_SPACE;
}

function includeAt(percent: number, bucket: number): boolean {
  return bucket < Math.round(percent * (BUCKET_SPACE / 100));
}

async function readRollout(file: string): Promise<RolloutFile | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<RolloutFile>;
    if (!Array.isArray(raw.steps) || typeof raw.unit !== 'string') return null;
    return { version: 1, unit: raw.unit, createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : new Date().toISOString(), currentIndex: typeof raw.currentIndex === 'number' ? raw.currentIndex : 0, steps: raw.steps };
  } catch {
    return null;
  }
}

async function writeRollout(file: string, data: RolloutFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

async function unitDivergentCases(ctx: CliContext, unit: string): Promise<number> {
  try {
    const report = JSON.parse(await fsp.readFile(path.join(ctx.config.artifactsDir, 'diff.json'), 'utf8')) as { cases?: Array<{ unit?: string; status?: string }> };
    if (!Array.isArray(report.cases)) return 0;
    return report.cases.filter((c) => c.unit === unit && c.status !== 'equal').length;
  } catch {
    return 0; // no diff artifact yet — nothing to hold on
  }
}

const rolloutCommand: CommandSpec = {
  name: 'rollout',
  summary: 'Hash-cohort percentage rollout for a unit: decide inclusion, plan stepped schedules, advance with auto-hold on divergence.',
  usage: 'ta rollout decide <unit> <cohortKey> [--percent N] | ta rollout plan <unit> --from A --to B --steps S | ta rollout advance <unit> | ta rollout status <unit>',
  description: 'Cohorts are assigned by a stable sha256 hash of unit:cohortKey into 10000 buckets; a schedule persists under .ta/rollout/<unit>.json and advancing is blocked (held) while .ta/diff.json shows divergence for the unit.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const pos = args.positionals;
      const sub = pos.length > 0 ? String(pos[0]) : '';
      const unit = pos.length > 1 ? String(pos[1]) : '';
      if (!sub || !unit) { ctx.log.error(`rollout: expected a subcommand and unit — ${rolloutCommand.usage ?? ''}`); return 2; }
      const file = rolloutPath(ctx, unit);
      const plan = await readRollout(file);

      if (sub === 'decide') {
        const cohortKey = pos.length > 2 ? String(pos[2]) : '';
        if (!cohortKey) { ctx.log.error('rollout: decide needs a cohort key (any stable id — user, request, tenant)'); return 2; }
        const current = plan ? (plan.steps[plan.currentIndex]?.percent ?? 0) : 0;
        const percentRaw = flagString(args.flags, 'percent') ?? String(current);
        const percent = Number(percentRaw);
        if (!Number.isFinite(percent) || percent < 0 || percent > 100) { ctx.log.error(`rollout: --percent must be 0..100 (got '${percentRaw}')`); return 2; }
        const bucket = cohortBucket(unit, cohortKey);
        const include = includeAt(percent, bucket);
        ctx.log.table([{ unit, cohortKey, bucket, percent: `${percent}%`, decision: include ? 'INCLUDE (port)' : 'EXCLUDE (original)' }]);
        ctx.log.info(`rollout: cohort bucket ${bucket}/${BUCKET_SPACE} vs gate ${Math.round(percent * (BUCKET_SPACE / 100))} — ${include ? 'ported code serves this cohort' : 'original code serves this cohort'}`);
        return 0;
      }

      if (sub === 'plan') {
        const from = Number(flagString(args.flags, 'from') ?? 0);
        const to = Number(flagString(args.flags, 'to') ?? 100);
        const steps = Number(flagString(args.flags, 'steps') ?? 10);
        if (![from, to, steps].every(Number.isFinite) || steps < 1 || from < 0 || to > 100 || to < from) {
          ctx.log.error(`rollout: plan needs --from --to in 0..100 and --steps >= 1 (got from=${from} to=${to} steps=${steps})`);
          return 2;
        }
        const table: RolloutStep[] = [];
        for (let i = 0; i < steps; i++) {
          const percent = Math.round(from + ((to - from) * i) / (steps - 1 || 1));
          table.push({ step: i, percent: Math.min(100, Math.max(0, percent)), status: i === 0 ? 'active' : 'pending' });
        }
        const data: RolloutFile = { version: 1, unit, createdAt: new Date().toISOString(), currentIndex: 0, steps: table };
        await writeRollout(file, data);
        ctx.log.table(data.steps.map((s) => ({ step: s.step, percent: `${s.percent}%`, status: s.status })));
        ctx.log.info(`rollout: ${steps}-step schedule for ${unit} written to ${path.relative(ctx.config.root, file)}`);
        return 0;
      }

      if (sub === 'advance') {
        if (!plan) { ctx.log.error(`rollout: no schedule for '${unit}' — create one with \`ta rollout plan ${unit}\``); return 2; }
        if (plan.currentIndex >= plan.steps.length - 1) { ctx.log.warn(`rollout: ${unit} already at final step (${plan.steps[plan.currentIndex]?.percent ?? 0}%)`); return 0; }
        const divergent = await unitDivergentCases(ctx, unit);
        if (divergent > 0) {
          const cur = plan.steps[plan.currentIndex];
          if (cur) cur.status = 'held';
          await writeRollout(file, plan);
          ctx.log.warn(`rollout: auto-hold — .ta/diff.json shows ${divergent} non-equal cases for '${unit}'; schedule frozen at ${cur?.percent ?? 0}% (resolve divergence, then retry)`);
          return 1;
        }
        const prev = plan.steps[plan.currentIndex];
        if (prev) prev.status = 'done';
        plan.currentIndex = Math.min(plan.currentIndex + 1, plan.steps.length - 1);
        const next = plan.steps[plan.currentIndex];
        if (next) next.status = 'active';
        await writeRollout(file, plan);
        ctx.log.table([{ unit, advancedTo: `${next?.percent ?? 0}%`, step: next?.step ?? 0, status: next?.status ?? '' }]);
        ctx.log.info(`rollout: ${unit} advanced ${prev?.percent ?? 0}% -> ${next?.percent ?? 0}% (0 divergent cases)`);
        return 0;
      }

      if (sub === 'status') {
        if (!plan) { ctx.log.warn(`rollout: no schedule for '${unit}' — the unit is at the default 0% (all cohorts on original)`); return 0; }
        const cur = plan.steps[plan.currentIndex];
        ctx.log.table([{ unit, createdAt: plan.createdAt, currentStep: cur?.step ?? 0, percent: `${cur?.percent ?? 0}%`, status: cur?.status ?? '', remainingSteps: plan.steps.length - 1 - plan.currentIndex }]);
        return 0;
      }

      ctx.log.error(`rollout: unknown subcommand '${sub}' — ${rolloutCommand.usage ?? ''}`);
      return 2;
    } catch (err) {
      ctx.log.error(`kill-gradual-rollout failed: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'kill-gradual-rollout',
  name: 'Gradual Rollout',
  category: 'kill',
  description: '`ta rollout` exposes a unit to a percentage of hash-derived cohorts instead of all-or-nothing: stable cohort buckets, validated percentage gates, persisted step schedules, and auto-hold while diffs still diverge.',
  keywords: ['rollout', 'cohort', 'hash', 'percentage', 'canary', 'kill'],
  features: [
    { id: 'kill-gradual-rollout:hash-cohort', name: 'Hash cohort', description: 'Assigns each cohort key to a stable bucket via sha256(unit:cohortKey) over a 10000-bucket space, so inclusion never re-shuffles between runs.', kind: 'utility' },
    { id: 'kill-gradual-rollout:percentage-gate', name: 'Percentage gate', description: 'Validates the percent flag to 0..100 and includes a cohort when its bucket falls below percent x 100 buckets; the schedule\'s current step supplies the default.', kind: 'policy' },
    { id: 'kill-gradual-rollout:auto-hold', name: 'Auto-hold', description: '`ta rollout advance` refuses to step while .ta/diff.json reports non-equal cases for the unit, marking the current step held and exiting nonzero.', kind: 'policy' },
    { id: 'kill-gradual-rollout:schedule-steps', name: 'Schedule steps', description: '`ta rollout plan` persists a from..to step table under .ta/rollout/<unit>.json with per-step pending/active/done/held status that advance/status report on.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(rolloutCommand);
    } catch (err) {
      ctx.log.warn(`kill-gradual-rollout registration failed: ${String(err)}`);
    }
  },
};

export default m;
