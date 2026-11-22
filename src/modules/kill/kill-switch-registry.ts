import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * kill-switch-registry — `ta kill` is the runtime kill-switch state store.
 * Per-unit kill/revive transitions (with owner + reason) are persisted to
 * .ta/kill-switches.json and appended to a capped audit trail; bulk ops
 * (`ta kill all` / `ta kill none`) flip every tracked unit in one command.
 * The health, metrics, and flap-guard modules read this same artifact.
 */

type SwitchAction = 'kill' | 'revive' | 'kill-all' | 'revive-all';

interface UnitState {
  state: 'killed' | 'active';
  owner: string;
  reason: string;
  at: string;
}

interface AuditEntry {
  ts: string;
  unit: string;
  action: SwitchAction;
  owner: string;
  reason: string;
  count?: number;
}

interface SwitchFile {
  version: number;
  units: Record<string, UnitState>;
  audit: AuditEntry[];
}

const AUDIT_CAP = 500;
const VIEW_SUBS = new Set(['list', 'audit', 'show']);

function switchesPath(ctx: CliContext): string {
  return path.join(ctx.config.artifactsDir, 'kill-switches.json');
}

async function readSwitches(file: string): Promise<SwitchFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Partial<SwitchFile>;
    const units = raw.units && typeof raw.units === 'object' && !Array.isArray(raw.units) ? raw.units : {};
    const audit = Array.isArray(raw.audit) ? raw.audit.filter((e) => e && typeof e.ts === 'string') : [];
    return { version: 1, units, audit };
  } catch {
    return { version: 1, units: {}, audit: [] };
  }
}

async function writeSwitches(file: string, data: SwitchFile): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

function flagString(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : String(v);
}

async function transition(
  file: string,
  sw: SwitchFile,
  unit: string,
  next: 'killed' | 'active',
  action: SwitchAction,
  own: string,
  reason: string,
): Promise<boolean> {
  const cur = sw.units[unit];
  const changed = cur?.state !== next;
  sw.units[unit] = { state: next, owner: own, reason, at: new Date().toISOString() };
  if (changed) sw.audit.push({ ts: new Date().toISOString(), unit, action, owner: own, reason });
  if (sw.audit.length > AUDIT_CAP) sw.audit = sw.audit.slice(sw.audit.length - AUDIT_CAP);
  await writeSwitches(file, sw);
  return changed;
}

const killCommand: CommandSpec = {
  name: 'kill',
  summary: 'Per-unit kill-switch registry: kill/revive units with owner+reason, bulk all/none, and list/show/audit views over .ta/kill-switches.json.',
  usage: 'ta kill <unit> [--reason R] [--owner O] | ta kill revive <unit> | ta kill all|none [--units a,b] | ta kill list | ta kill audit [N] | ta kill show <unit>',
  description: 'Persists per-unit kill-switch state (owner, reason, timestamp) with a capped audit trail; health, metrics, and flap-guard modules consume the same file.',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const file = switchesPath(ctx);
      const sw = await readSwitches(file);
      const own = flagString(args.flags, 'owner') ?? process.env['USER'] ?? process.env['USERNAME'] ?? 'unknown';
      const reason = flagString(args.flags, 'reason') ?? '(no reason given)';
      const pos = args.positionals;
      const first = pos.length > 0 ? str(pos[0]) : '';

      if (first === '') {
        ctx.log.error(`kill: missing unit or subcommand — ${killCommand.usage ?? 'ta kill <unit>'}`);
        return 2;
      }
      if (first === 'list') {
        const rows = Object.entries(sw.units).map(([unit, s]) => ({ unit, state: s.state, owner: s.owner, reason: s.reason, at: s.at }));
        if (rows.length === 0) ctx.log.info('kill: no switches recorded yet — `ta kill <unit>` kills one');
        ctx.log.table(rows);
        return 0;
      }
      if (first === 'audit') {
        const limit = Math.max(1, Number(flagString(args.flags, 'limit') ?? pos[1] ?? 20) || 20);
        const rows = sw.audit.slice(-limit).reverse().map((e) => ({ ts: e.ts, unit: e.unit, action: e.action, owner: e.owner, reason: e.reason }));
        if (rows.length === 0) ctx.log.info('kill: audit trail empty');
        ctx.log.table(rows);
        return 0;
      }
      if (first === 'show') {
        const unit = str(pos[1] ?? '');
        if (!unit) { ctx.log.error('kill: `show` needs a unit name'); return 2; }
        const s = sw.units[unit];
        if (!s) { ctx.log.warn(`kill: unit '${unit}' has no switch state (defaults to active/port)`); return 0; }
        ctx.log.table([{ unit, state: s.state, owner: s.owner, reason: s.reason, at: s.at }]);
        for (const e of sw.audit.filter((a) => a.unit === unit).slice(-5).reverse()) ctx.log.info(`audit ${e.ts} ${e.action} by ${e.owner} — ${e.reason}`);
        return 0;
      }

      if (first === 'revive') {
        const unit = str(pos[1] ?? '');
        if (!unit) { ctx.log.error('kill: `revive` needs a unit name'); return 2; }
        const changed = await transition(file, sw, unit, 'active', 'revive', own, reason);
        ctx.log.info(`kill: ${unit} revived by ${own} — ${reason}${changed ? '' : ' (state unchanged, no duplicate audit entry)'}`);
        return 0;
      }
      if (first === 'all' || first === 'none') {
        const next = first === 'all' ? 'killed' : 'active';
        const action: SwitchAction = first === 'all' ? 'kill-all' : 'revive-all';
        const listed = (flagString(args.flags, 'units') ?? '').split(',').map((s) => s.trim()).filter((s) => s !== '');
        const targets = listed.length > 0 ? listed : Object.keys(sw.units);
        if (targets.length === 0) { ctx.log.error('kill: no tracked units — pass --units a,b to kill named units'); return 2; }
        for (const unit of targets) await transition(file, sw, unit, next, action, own, reason);
        sw.audit.push({ ts: new Date().toISOString(), unit: '*', action, owner: own, reason, count: targets.length });
        if (sw.audit.length > AUDIT_CAP) sw.audit = sw.audit.slice(sw.audit.length - AUDIT_CAP);
        await writeSwitches(file, sw);
        ctx.log.table(targets.map((unit) => ({ unit, state: next, owner: own, reason })));
        ctx.log.info(`kill: bulk ${action} — ${targets.length} units by ${own} — ${reason}`);
        return 0;
      }

      const unit = first; // bare `ta kill <unit>` kills that unit
      const changed = await transition(file, sw, unit, 'killed', 'kill', own, reason);
      ctx.log.info(`kill: ${unit} killed by ${own} — ${reason}${changed ? '' : ' (already killed, no duplicate audit entry)'}`);
      return 0;
    } catch (err) {
      ctx.log.error(`kill-switch-registry failed: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
  },
};

const m: Module = {
  id: 'kill-switch-registry',
  name: 'Switch Registry',
  category: 'kill',
  description: '`ta kill` keeps per-unit kill-switch state with owner and reason in .ta/kill-switches.json, appends every transition to a capped audit trail, and offers bulk kill/revive for all tracked units at once.',
  keywords: ['kill-switch', 'registry', 'owner', 'reason', 'audit', 'bulk'],
  features: [
    { id: 'kill-switch-registry:unit-state', name: 'Unit state', description: 'Persists per-unit killed/active state with owner, reason, and timestamp; re-issuing the same transition is a no-op that does not pollute the audit trail.', kind: 'command' },
    { id: 'kill-switch-registry:owner-reason', name: 'Owner and reason', description: 'Every transition records an owner (--owner or $USER) and a reason (--reason, explicit default when omitted) so kills are always attributable.', kind: 'command' },
    { id: 'kill-switch-registry:audit-trail', name: 'Audit trail', description: 'Appends each transition to a capped (500-entry) audit log viewable with `ta kill audit` or per-unit with `ta kill show <unit>`.', kind: 'command' },
    { id: 'kill-switch-registry:bulk-ops', name: 'Bulk ops', description: '`ta kill all` / `ta kill none` flip every tracked unit (or an explicit --units list) in one command, recorded as a single count-carrying audit entry.', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(killCommand);
    } catch (err) {
      ctx.log.warn(`kill-switch-registry registration failed: ${String(err)}`);
    }
  },
};

export default m;
