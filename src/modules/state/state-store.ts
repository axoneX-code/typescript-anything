import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * state-store — `ta state` owns .ta/state.json, the typed persisted store the
 * rest of the state category builds on: every write lands through an atomic
 * temp-file + fsync + rename, the file always carries a schemaVersion stamp
 * (latest step shipped by state-migrations), and get/set/dump speak
 * JSON-typed values.
 */

const SCHEMA_VERSION = 3;           // schema-version stamp kept in sync with state-migrations
const KEY_RE = /^[A-Za-z0-9_-]+$/;  // typed keys: no spaces, slashes, or dots

interface StateFile {
  schemaVersion: number;
  updatedAt: string;
  data: Record<string, unknown>;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** atomic-write: temp file in the target dir, fsync, then rename over the target. */
async function writeAtomic(file: string, text: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(text, 'utf8');
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fsp.rename(tmp, file);
}

/** Load the store; a missing or corrupt file yields a fresh schema-version-stamped store. */
async function loadState(file: string): Promise<StateFile> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
    return {
      schemaVersion: typeof raw['schemaVersion'] === 'number' ? raw['schemaVersion'] : 0,
      updatedAt: typeof raw['updatedAt'] === 'string' ? raw['updatedAt'] : '',
      data: isRecord(raw['data']) ? raw['data'] : {},
    };
  } catch {
    return { schemaVersion: SCHEMA_VERSION, updatedAt: new Date().toISOString(), data: {} };
  }
}

/** typed-get-set: CLI values are parsed as JSON first; non-JSON text stays a string. */
function parseValue(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

const stateCommand: CommandSpec = {
  name: 'state',
  summary: 'Typed .ta/state.json store: JSON-typed get/set with atomic durable writes and a full dump.',
  usage: 'ta state get <key> | ta state set <key> <json> | ta state dump',
  description: 'Persists typed values under .ta/state.json via temp-file+rename atomic writes; the file is stamped with schemaVersion so state-migrations can evolve it.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const file = path.join(ctx.config.artifactsDir, 'state.json');
    const action = args.positionals[0] ?? '';
    if (action === 'get') {
      const key = args.positionals[1] ?? '';
      if (!KEY_RE.test(key)) {
        ctx.log.error(`state get: "${key}" is not a valid key (expected ${KEY_RE.source})`);
        return 2;
      }
      const state = await loadState(file);
      if (!(key in state.data)) {
        ctx.log.error(`state get: key "${key}" is not set — run: ta state set ${key} <json>`);
        return 1;
      }
      ctx.log.info(JSON.stringify(state.data[key], null, 2));
      return 0;
    }
    if (action === 'set') {
      const key = args.positionals[1] ?? '';
      const raw = args.positionals[2] ?? '';
      if (!KEY_RE.test(key) || raw === '') {
        ctx.log.error('state set: usage — ta state set <key> <json-value>');
        return 2;
      }
      const state = await loadState(file);
      if (state.schemaVersion > SCHEMA_VERSION) {
        ctx.log.warn(`state set: store schema v${state.schemaVersion} is newer than known v${SCHEMA_VERSION} — writing the key anyway (tolerant)`);
      }
      state.data[key] = parseValue(raw);
      state.updatedAt = new Date().toISOString();
      await writeAtomic(file, JSON.stringify(state, null, 2) + '\n');
      ctx.log.info(`state set: ${key} = ${JSON.stringify(state.data[key])} — written atomically (tmp + rename)`);
      return 0;
    }
    if (action === 'dump') {
      const state = await loadState(file);
      ctx.log.info(JSON.stringify(state, null, 2));
      ctx.log.table([{ keys: Object.keys(state.data).length, schemaVersion: state.schemaVersion, updatedAt: state.updatedAt }]);
      return 0;
    }
    ctx.log.error('state: unknown action — use: ta state get <key> | set <key> <json> | dump');
    return 2;
  },
};

const m: Module = {
  id: 'state-store',
  name: 'State Store',
  category: 'state',
  description: '`ta state` persists typed JSON values in .ta/state.json with atomic temp-file+rename writes, a schemaVersion stamp, and get/set/dump subcommands.',
  keywords: ['state', 'store', 'json', 'atomic', 'persist'],
  features: [
    { id: 'state-store:atomic-write', name: 'Atomic write', description: 'Every save writes a temp file in the same directory, fsyncs it, then renames it over .ta/state.json — readers never observe a torn file.', kind: 'utility' },
    { id: 'state-store:schema-version', name: 'Schema version', description: 'New stores are stamped schemaVersion 3 (the latest migration step) and loads tolerate newer stamps with a warning instead of failing.', kind: 'utility' },
    { id: 'state-store:typed-get-set', name: 'Typed get/set', description: 'set parses values as JSON (numbers, booleans, null, objects, arrays) with a string fallback; keys are validated against a strict pattern; get prints the stored JSON.', kind: 'command' },
    { id: 'state-store:dump', name: 'Dump', description: 'ta state dump prints the whole store (schemaVersion, updatedAt, data) plus a summary table of key count and schema version.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(stateCommand);
  },
};

export default m;
