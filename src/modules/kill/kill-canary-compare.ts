import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * kill-canary-compare — `ta canary <unit>` samples recorded diff cases for a
 * unit, compares them, and escalates the sample (doubling coverage, up to
 * --max-rounds) whenever mismatches appear. The final verdict — promote, hold,
 * or abort — is written to .ta/canary-<unit>.json together with per-round
 * metrics; abort exits nonzero so CI can treat it as a kill signal.
 */

interface DiffCase {
  id?: string;
  unit?: string;
  status?: string;
}

interface CanaryRound {
  round: number;
  sampleSize: number;
  coveragePct: number;
  mismatches: number;
  mismatchIds: string[];
}

interface CanaryFile {
  unit: string;
  sampledAt: string;
  total: number;
  verdict: 'promote' | 'hold' | 'abort';
  rounds: CanaryRound[];
}

const MISMATCH_STATUS = new Set(['divergent', 'error', 'timeout']);

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function flagNumber(flags: Record<string, string | boolean>, key: string, def: number): number {
  const n = Number(flagString(flags, key) ?? def);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : def;
}

function strideSample<T>(items: T[], size: number): T[] {
  if (items.length <= size) return [...items];
  const stride = Math.max(1, Math.floor(items.length / size));
  const out: T[] = [];
  for (let i = 0; i < items.length && out.length < size; i += stride) out.push(items[i]);
  return out;
}

async function readUnitCases(ctx: CliContext, unit: string): Promise<DiffCase[] | null> {
  try {
    const report = JSON.parse(await fsp.readFile(path.join(ctx.config.artifactsDir, 'diff.json'), 'utf8')) as { cases?: DiffCase[] };
    if (!Array.isArray(report.cases)) return null;
    return report.cases.filter((c) => c.unit === unit);
  } catch {
    return null;
  }
}

function canaryPath(ctx: CliContext, unit: string): string {
  const safe = unit.replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join(ctx.config.artifactsDir, `canary-${safe}.json`);
}

const canaryCommand: CommandSpec = {
  name: 'canary',
  summary: 'Sampled A/B comparison for one unit with escalation: clean samples promote, mismatching samples grow until the verdict is hold or abort.',
  usage: 'ta canary <unit> [--sample N] [--max-rounds R]',
  description: 'Reads the unit\'s cases from .ta/diff.json, samples them at a deterministic stride, doubles the sample on any mismatch (bounded by --max-rounds), and persists the verdict + per-round metrics to .ta/canary-<unit>.json.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const unit = args.positionals.length > 0 ? String(args.positionals[0]) : '';
      if (!unit) { ctx.log.error(`canary: unit name required — ${canaryCommand.usage ?? ''}`); return 2; }
      const wantedSample = flagNumber(args.flags, 'sample', 10);
      const maxRounds = flagNumber(args.flags, 'max-rounds', 4);

      const cases = await readUnitCases(ctx, unit);
      if (cases === null) { ctx.log.error('canary: no readable .ta/diff.json — run `ta diff` first'); return 2; }
      if (cases.length === 0) { ctx.log.error(`canary: unit '${unit}' has no diff cases — record and diff it first`); return 2; }

      const ordered = [...cases].sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));
      const rounds: CanaryRound[] = [];
      let sampleSize = Math.min(wantedSample, ordered.length);
      let mismatches = 0;
      let round = 0;
      while (true) {
        const sample = strideSample(ordered, sampleSize);
        const bad = sample.filter((c) => MISMATCH_STATUS.has(String(c.status ?? '')));
        mismatches = bad.length;
        rounds.push({
          round,
          sampleSize: sample.length,
          coveragePct: Math.round((sample.length / ordered.length) * 100),
          mismatches,
          mismatchIds: bad.slice(0, 10).map((c) => String(c.id ?? '?')),
        });
        const coverageFull = sample.length >= ordered.length;
        if (mismatches === 0 || coverageFull || round + 1 >= maxRounds) break;
        sampleSize = Math.min(ordered.length, sampleSize * 2); // mismatch-escalate: grow the sample
        round++;
      }

      const coverageFull = rounds[rounds.length - 1]?.coveragePct === 100;
      const verdict: CanaryFile['verdict'] = mismatches === 0 ? 'promote' : coverageFull ? 'abort' : 'hold';
      const report: CanaryFile = { unit, sampledAt: new Date().toISOString(), total: ordered.length, verdict, rounds };
      const file = canaryPath(ctx, unit);
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');

      ctx.log.table(rounds.map((r) => ({
        round: r.round, sample: String(r.sampleSize), coverage: `${r.coveragePct}%`, mismatches: String(r.mismatches),
      })));
      ctx.log.table([{ unit, total: String(ordered.length), verdict, rounds: String(rounds.length), artifact: path.relative(ctx.config.root, file) }]);

      if (verdict === 'abort') {
        ctx.log.error(`canary: ABORT for '${unit}' — ${mismatches} mismatches at 100% coverage; keep the original implementation (ta kill ${unit})`);
        return 1;
      }
      if (verdict === 'hold') {
        ctx.log.warn(`canary: HOLD for '${unit}' — ${mismatches} mismatches but coverage < 100% after ${rounds.length} rounds; rerun with --max-rounds higher or --sample larger`);
        return 0;
      }
      ctx.log.info(`canary: promote '${unit}' — sample of ${rounds[0]?.sampleSize ?? 0}/${ordered.length} cases clean after ${rounds.length} round(s)`);
      return 0;
    } catch (err) {
      ctx.log.error(`kill-canary-compare failed: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'kill-canary-compare',
  name: 'Canary Compare',
  category: 'kill',
  description: '`ta canary <unit>` runs a sampled A/B comparison over recorded diff cases: deterministic stride sampling, automatic sample escalation on mismatch, and promote/hold/abort verdicts persisted with per-round metrics.',
  keywords: ['canary', 'ab-test', 'sample', 'escalation', 'abort', 'kill'],
  features: [
    { id: 'kill-canary-compare:stride-sample', name: 'Stride sample', description: 'Deterministic every-kth-case stride sampling over id-sorted diff cases for the unit, so canary runs are reproducible without a random seed.', kind: 'command' },
    { id: 'kill-canary-compare:mismatch-escalate', name: 'Mismatch escalate', description: 'Any mismatch in a sampled round doubles the sample size (bounded by --max-rounds) and re-evaluates, growing coverage exactly as far as the evidence demands.', kind: 'policy' },
    { id: 'kill-canary-compare:abort-verdict', name: 'Abort verdict', description: 'Mismatches at 100% coverage yield an abort verdict, a loud error, exit code 1, and a concrete `ta kill <unit>` recommendation; partial coverage yields hold.', kind: 'policy' },
    { id: 'kill-canary-compare:canary-metrics', name: 'Canary metrics', description: 'Per-round sample size, coverage percent, mismatch count, and mismatch ids are persisted to .ta/canary-<unit>.json and rendered as tables.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(canaryCommand);
    } catch (err) {
      ctx.log.warn(`kill-canary-compare registration failed: ${String(err)}`);
    }
  },
};

export default m;
