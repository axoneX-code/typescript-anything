import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-migrations — `ta migrate` evolves .ta/state.json forward through
 * versioned steps (v1 stamp, v2 stats block, v3 history block + cacheTTL
 * rename) with back-compat loading of legacy shapes, one-step rollback via
 * --rollback, and an append-only audit trail in .ta/migrations.json.
 */

const LATEST = 3;
const AUDIT_LIMIT = 100;

interface State { schemaVersion: number; updatedAt: string; data: Record<string, unknown> }
interface Step { to: number; note: string; up: (s: State) => void; down: (s: State) => void }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const STEPS: readonly Step[] = [
  {
    to: 1,
    note: 'stamp schemaVersion 1 on unversioned stores',
    up: (s) => { s.schemaVersion = 1; },
    down: (s) => { s.schemaVersion = 0; },
  },
  {
    to: 2,
    note: 'add data.stats {gets, sets} counters',
    up: (s) => { if (!isRecord(s.data['stats'])) s.data['stats'] = { gets: 0, sets: 0 }; },
    down: (s) => { delete s.data['stats']; },
  },
  {
    to: 3,
    note: 'add data.history counter and rename cacheTTL to cache.ttlMs',
    up: (s) => {
      if (!isRecord(s.data['history'])) s.data['history'] = { appends: 0 };
      if (typeof s.data['cacheTTL'] === 'number') {
        s.data['cache'] = { ttlMs: s.data['cacheTTL'] };
        delete s.data['cacheTTL'];
      }
    },
    down: (s) => {
      delete s.data['history'];
      if (isRecord(s.data['cache']) && typeof s.data['cache']['ttlMs'] === 'number') {
        s.data['cacheTTL'] = s.data['cache']['ttlMs'];
        delete s.data['cache'];
      }
    },
  },
];

async function writeAtomic(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, text, 'utf8');
  await fsp.rename(tmp, file);
}

/** Back-compat loader: legacy top-level keys (pre-store shapes) are lifted into data. */
async function loadState(file: string): Promise<{ state: State; existed: boolean }> {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return { state: { schemaVersion: LATEST, updatedAt: new Date().toISOString(), data: {} }, existed: false };
  }
  const data: Record<string, unknown> = isRecord(raw['data']) ? raw['data'] : {};
  for (const k of Object.keys(raw)) {
    if (k !== 'schemaVersion' && k !== 'updatedAt' && k !== 'data' && !(k in data)) data[k] = raw[k];
  }
  return {
    state: {
      schemaVersion: typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 0,
      updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'] : new Date().toISOString(),
      data,
    },
    existed: true,
  };
}

async function auditAppend(auditFile: string, entry: Record<string, unknown>): Promise<void> {
  let entries: unknown[] = [];
  try {
    const prev = JSON.parse(await fsp.readFile(auditFile, 'utf8')) as Record<string, unknown>;
    if (Array.isArray(prev['entries'])) entries = prev['entries'];
  } catch {
    // first audit entry — the file starts empty
  }
  entries.push(entry);
  await writeAtomic(auditFile, `${JSON.stringify({ entries: entries.slice(-AUDIT_LIMIT) }, null, 2)}\n`);
}

const migrateCommand: CommandSpec = {
  name: 'migrate',
  summary: 'Run versioned schema migrations over .ta/state.json (steps, back-compat, one-step rollback, audit trail).',
  usage: 'ta migrate [--rollback]',
  description: 'Walks .ta/state.json forward to the latest schema step (or one step back with --rollback), normalizing legacy shapes, and appends every applied step to the .ta/migrations.json audit trail.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const dir = ctx.config.artifactsDir;
    const file = path.join(dir, 'state.json');
    const auditFile = path.join(dir, 'migrations.json');
    const rollback = args.flags['rollback'] === true;
    const { state, existed } = await loadState(file);

    if (!existed) {
      await writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
      await auditAppend(auditFile, { ts: new Date().toISOString(), action: 'init', to: LATEST, note: 'no prior state.json — initialized empty store at the latest schema' });
      ctx.log.info(`migrate: initialized fresh state at v${LATEST} (audit recorded)`);
      return 0;
    }
    if (state.schemaVersion > LATEST) {
      ctx.log.error(`migrate: state schema v${state.schemaVersion} is newer than the latest known step (v${LATEST}) — refusing to touch it`);
      return 1;
    }

    if (rollback) {
      if (state.schemaVersion <= 1) {
        ctx.log.info('migrate: already at v1, the earliest reversible schema — nothing to roll back');
        return 0;
      }
      const step = STEPS[state.schemaVersion - 1];
      step.down(state);
      const from = state.schemaVersion;
      state.schemaVersion = from - 1;
      await writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
      await auditAppend(auditFile, { ts: new Date().toISOString(), action: 'rollback', from, to: state.schemaVersion, note: `undid: ${step.note}` });
      ctx.log.info(`migrate: rolled back v${from} -> v${state.schemaVersion} (undid: ${step.note})`);
      return 0;
    }

    const from = state.schemaVersion;
    const applied: string[] = [];
    while (state.schemaVersion < LATEST) {
      const step = STEPS[state.schemaVersion];
      step.up(state);
      state.schemaVersion = step.to;
      applied.push(`v${step.to}: ${step.note}`);
    }
    if (applied.length === 0) {
      ctx.log.info(`migrate: state schema v${state.schemaVersion} is current (latest v${LATEST}) — nothing to do`);
      return 0;
    }
    state.updatedAt = new Date().toISOString();
    await writeAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
    await auditAppend(auditFile, { ts: new Date().toISOString(), action: 'migrate', from, to: state.schemaVersion, steps: applied });
    for (const line of applied) ctx.log.info(`migrate: applied ${line}`);
    ctx.log.info(`migrate: v${from} -> v${state.schemaVersion} complete — audit appended to .ta/migrations.json`);
    return 0;
  },
};

const m: Module = {
  id: 'state-migrations',
  name: 'State Migrations',
  category: 'state',
  description: '`ta migrate` evolves .ta/state.json through versioned steps with back-compat loading of legacy shapes, one-step rollback, and an append-only audit trail in .ta/migrations.json.',
  keywords: ['migration', 'schema', 'version', 'upgrade', 'rollback'],
  features: [
    { id: 'state-migrations:steps', name: 'Versioned steps', description: 'Steps v1 (version stamp), v2 (stats counters), v3 (history counter + cacheTTL→cache.ttlMs rename) run in order until the store reaches the latest known schema.', kind: 'transform' },
    { id: 'state-migrations:back-compat', name: 'Back-compat', description: 'Loading lifts unknown legacy top-level keys into data, treats missing schemaVersion as v0, initializes absent files at the latest schema, and refuses stores from newer schemas.', kind: 'policy' },
    { id: 'state-migrations:rollback', name: 'Rollback', description: '--rollback undoes exactly one step using each step\'s recorded inverse and refuses to go below v1, the earliest reversible schema.', kind: 'command' },
    { id: 'state-migrations:audit', name: 'Audit trail', description: 'Every init, migrate, and rollback appends {ts, action, from, to, steps} to .ta/migrations.json, capped at the 100 newest entries.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerCommand(migrateCommand);
  },
};

export default m;
