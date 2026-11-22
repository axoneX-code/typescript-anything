import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * kill-dual-run — `ta dual` is the A/B execution bookkeeping: it tallies each
 * unit's original-vs-port case outcomes from .ta/diff.json, selects a winner
 * (the port only wins on a completely clean case set), auto-demotes losing
 * units into the kill-switch registry (.ta/kill-switches.json), and queues
 * mirror requests that the shadow-traffic section reports as pending.
 */

interface DiffCase { id?: string; unit?: string; status?: string; }
interface RegistryFile {
  version: number;
  units: Record<string, { state: 'killed' | 'active'; owner: string; reason: string; at: string }>;
  audit: Array<{ ts: string; unit: string; action: string; owner: string; reason: string; count?: number }>;
}
interface MirrorQueue {
  version: number;
  requests: Array<{ unit: string; cases: number; requestedAt: string }>;
}

const QUEUE_CAP = 200;
const NON_EQUAL = new Set(['divergent', 'error', 'timeout']);

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

async function readDiffCases(ctx: CliContext): Promise<DiffCase[] | null> {
  try {
    const report = JSON.parse(await fsp.readFile(path.join(ctx.config.artifactsDir, 'diff.json'), 'utf8')) as { cases?: DiffCase[] };
    return Array.isArray(report.cases) ? report.cases : null;
  } catch {
    return null;
  }
}

async function readRegistry(ctx: CliContext): Promise<RegistryFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(ctx.config.artifactsDir, 'kill-switches.json'), 'utf8')) as Partial<RegistryFile>;
    const units = raw.units && typeof raw.units === 'object' && !Array.isArray(raw.units) ? raw.units : {};
    const audit = Array.isArray(raw.audit) ? raw.audit : [];
    return { version: 1, units, audit };
  } catch {
    return { version: 1, units: {}, audit: [] };
  }
}

async function writeRegistry(ctx: CliContext, reg: RegistryFile): Promise<void> {
  const file = path.join(ctx.config.artifactsDir, 'kill-switches.json');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(reg, null, 2) + '\n', 'utf8');
}

interface Tally { equal: number; nonEqual: number; total: number; }

function tallyUnit(cases: DiffCase[], unit: string): Tally {
  const own = cases.filter((c) => c.unit === unit);
  const nonEqual = own.filter((c) => NON_EQUAL.has(String(c.status ?? ''))).length;
  return { equal: own.length - nonEqual, nonEqual, total: own.length };
}

function winnerOf(t: Tally): 'port' | 'original' | 'no-evidence' {
  if (t.total === 0) return 'no-evidence';
  return t.nonEqual === 0 ? 'port' : 'original';
}

const dualCommand: CommandSpec = {
  name: 'dual',
  summary: 'A/B bookkeeping from .ta/diff.json: per-unit tallies, winner selection, auto-demote of losers into the kill registry, and mirror request queueing.',
  usage: 'ta dual status [unit] | ta dual winner <unit> [--demote 0|1] | ta dual mirror <unit> [--cases K]',
  description: 'The port side wins a unit only when every recorded case is equal; any divergence makes the original the winner, and (unless --demote 0) losing units are killed in .ta/kill-switches.json under owner kill-dual-run.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const pos = args.positionals;
      const sub = pos.length > 0 ? String(pos[0]) : '';
      const unit = pos.length > 1 ? String(pos[1]) : '';
      const cases = await readDiffCases(ctx);
      if (cases === null) { ctx.log.error('dual: no readable .ta/diff.json — run `ta diff` to produce A/B evidence'); return 2; }

      if (sub === 'status') {
        const units = [...new Set(cases.map((c) => String(c.unit ?? '')).filter((u) => u !== ''))].sort();
        const selected = unit ? units.filter((u) => u === unit) : units;
        if (selected.length === 0) { ctx.log.warn(`dual: ${unit ? `unit '${unit}' has` : 'no units have'} diff cases yet`); return 0; }
        ctx.log.table(selected.map((u) => {
          const t = tallyUnit(cases, u);
          return { unit: u, 'A=original equal': String(t.equal), 'B=port non-equal': String(t.nonEqual), total: String(t.total), winner: winnerOf(t) };
        }));
        return 0;
      }

      if (sub === 'winner') {
        if (!unit) { ctx.log.error('dual: winner needs a unit name'); return 2; }
        const t = tallyUnit(cases, unit);
        const winner = winnerOf(t);
        if (winner === 'no-evidence') { ctx.log.warn(`dual: no diff cases for '${unit}' — refusing to pick a winner without evidence`); return 2; }
        const demote = flagString(args.flags, 'demote') !== '0';
        if (winner === 'original') {
          if (demote) {
            const reg = await readRegistry(ctx);
            const now = new Date().toISOString();
            const reason = `auto-demote: ${t.nonEqual}/${t.total} cases non-equal`;
            reg.units[unit] = { state: 'killed', owner: 'kill-dual-run', reason, at: now };
            reg.audit.push({ ts: now, unit, action: 'kill', owner: 'kill-dual-run', reason });
            if (reg.audit.length > 500) reg.audit = reg.audit.slice(reg.audit.length - 500);
            await writeRegistry(ctx, reg);
            ctx.log.warn(`dual: original wins '${unit}' — auto-demoted into kill-switches.json (${reason})`);
          } else {
            ctx.log.warn(`dual: original wins '${unit}' (${t.nonEqual}/${t.total} non-equal) — demote skipped (--demote 0)`);
          }
          return 1;
        }
        ctx.log.info(`dual: port wins '${unit}' — all ${t.total} recorded cases equal; the original can retire`);
        return 0;
      }

      if (sub === 'mirror') {
        if (!unit) { ctx.log.error('dual: mirror needs a unit name'); return 2; }
        const want = Number(flagString(args.flags, 'cases') ?? 10);
        const k = Number.isFinite(want) && want > 0 ? Math.floor(want) : 10;
        const file = path.join(ctx.config.artifactsDir, 'dual-mirror.json');
        let queue: MirrorQueue = { version: 1, requests: [] };
        try {
          const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<MirrorQueue>;
          if (Array.isArray(raw.requests)) queue = { version: 1, requests: raw.requests.filter((r) => r && typeof r.unit === 'string') };
        } catch {
          /* fresh queue */
        }
        queue.requests.push({ unit, cases: k, requestedAt: new Date().toISOString() });
        if (queue.requests.length > QUEUE_CAP) queue.requests = queue.requests.slice(queue.requests.length - QUEUE_CAP);
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(queue, null, 2) + '\n', 'utf8');
        ctx.log.table([{ unit, cases: String(k), queued: String(queue.requests.length) }]);
        ctx.log.info(`dual: mirror request for '${unit}' queued (${k} cases) — the shadow-traffic report lists ${queue.requests.length} pending request(s)`);
        return 0;
      }

      ctx.log.error(`dual: unknown subcommand '${sub}' — ${dualCommand.usage ?? ''}`);
      return 2;
    } catch (err) {
      ctx.log.error(`kill-dual-run failed: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'kill-dual-run',
  name: 'Dual Run',
  category: 'kill',
  description: '`ta dual` keeps A/B execution bookkeeping over recorded diff cases: per-unit original-vs-port tallies, strict winner selection, auto-demotion of losing units into the kill-switch registry, and mirror request queueing for the shadow report.',
  keywords: ['dual-run', 'ab', 'winner', 'demote', 'mirror', 'kill'],
  features: [
    { id: 'kill-dual-run:ab-bookkeeping', name: 'A/B bookkeeping', description: '`ta dual status [unit]` tallies equal vs non-equal (divergent/error/timeout) cases per unit straight from .ta/diff.json, one table row per unit.', kind: 'command' },
    { id: 'kill-dual-run:winner-selection', name: 'Winner selection', description: 'The port side wins a unit only when every recorded case is equal; any single non-equal case crowns the original, and zero evidence refuses to pick a winner.', kind: 'policy' },
    { id: 'kill-dual-run:auto-demote', name: 'Auto-demote', description: 'When the original wins, the unit is killed in .ta/kill-switches.json under owner kill-dual-run with the exact non-equal counts as reason (skippable with --demote 0).', kind: 'policy' },
    { id: 'kill-dual-run:request-mirror', name: 'Request mirror', description: '`ta dual mirror <unit> --cases K` queues a shadow-mirror request into .ta/dual-mirror.json (capped at 200) that the shadow-traffic report counts as pending.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(dualCommand);
    } catch (err) {
      ctx.log.warn(`kill-dual-run registration failed: ${String(err)}`);
    }
  },
};

export default m;
