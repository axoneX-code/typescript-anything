import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, Module, ResolvedConfig } from '../../types.js';

const GENESIS = 'ta-merkle-v1';
const MAX_CHECKPOINTS = 512;
const MIN_INTERVAL = 32;

function sha(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

function genesisRoot(): string {
  return sha(GENESIS);
}

interface ChainState {
  root: string;
  count: number;
  checkpoints: Record<string, string>;
  interval: number;
}

/** Hash-linked chain: root_i = sha256(root_{i-1} '\n' id_i). */
function chainFrom(root: string, ids: readonly string[]): { root: string; checkpoints: Record<string, string>; interval: number } {
  let cur = root;
  const checkpoints: Record<string, string> = {};
  const interval = Math.max(MIN_INTERVAL, Math.ceil(ids.length / MAX_CHECKPOINTS) || MIN_INTERVAL);
  for (let i = 0; i < ids.length; i++) {
    cur = sha(`${cur}\n${ids[i]}`);
    if ((i + 1) % interval === 0) checkpoints[String(i + 1)] = cur;
  }
  return { root: cur, checkpoints, interval };
}

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

async function readIds(file: string): Promise<{ ids: string[]; invalid: number }> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return { ids: [], invalid: 0 };
  }
  const ids: string[] = [];
  let invalid = 0;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const row = JSON.parse(t) as Record<string, unknown>;
      if (typeof row['id'] === 'string' && row['id']) ids.push(row['id']);
      else invalid++;
    } catch {
      invalid++;
    }
  }
  return { ids, invalid };
}

async function readState(file: string): Promise<ChainState | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
    if (typeof raw['root'] !== 'string' || typeof raw['count'] !== 'number') return null;
    const checkpoints = (raw['checkpoints'] ?? {}) as Record<string, string>;
    const interval = typeof raw['interval'] === 'number' ? (raw['interval'] as number) : MIN_INTERVAL;
    return { root: raw['root'] as string, count: raw['count'] as number, checkpoints, interval };
  } catch {
    return null;
  }
}

async function writeState(file: string, state: ChainState): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const body = {
    algorithm: 'sha256',
    genesis: GENESIS,
    root: state.root,
    count: state.count,
    checkpoints: state.checkpoints,
    interval: state.interval,
    updatedAt: new Date().toISOString(),
  };
  await fsp.writeFile(tmp, JSON.stringify(body, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const merkleVerifyCommand: CommandSpec = {
  name: 'merkle-verify',
  summary: 'Recompute the sha256 case-id chain and compare it against .ta/merkle.json.',
  description:
    'Tamper evidence for the evidence file: adding, removing or reordering cases changes the root. Stored checkpoints localize the first divergent segment of the chain.',
  usage: 'ta merkle-verify',
  run: async (_args, ctx) => {
    const casesFile = artifactFile(ctx.config, 'cases.jsonl');
    const merkleFile = artifactFile(ctx.config, 'merkle.json');
    const { ids } = await readIds(casesFile);
    const stored = await readState(merkleFile);
    if (!stored) {
      ctx.log.error(`no merkle state at ${merkleFile} — record evidence first`);
      return 1;
    }
    const rebuilt = chainFrom(genesisRoot(), ids);
    ctx.log.table([
      { metric: 'stored root', value: `${stored.root.slice(0, 16)}…` },
      { metric: 'current root', value: `${rebuilt.root.slice(0, 16)}…` },
      { metric: 'stored count', value: String(stored.count) },
      { metric: 'current count', value: String(ids.length) },
    ]);
    if (rebuilt.root === stored.root && ids.length === stored.count) {
      ctx.log.info(`merkle chain intact: ${ids.length} cases, root ${rebuilt.root.slice(0, 16)}…`);
      return 0;
    }
    // localize the first divergent segment using stored checkpoints
    let cur = genesisRoot();
    let firstBad: string | null = null;
    let prevIndex = 0;
    const cpIndexes = Object.keys(stored.checkpoints)
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    for (const cpIndex of cpIndexes) {
      if (cpIndex <= 0 || cpIndex > ids.length) break;
      for (let i = prevIndex; i < cpIndex; i++) cur = sha(`${cur}\n${ids[i]}`);
      if (cur !== stored.checkpoints[String(cpIndex)]) {
        firstBad = `between cases ${prevIndex + 1} and ${cpIndex}`;
        break;
      }
      prevIndex = cpIndex;
    }
    if (ids.length < stored.count) {
      ctx.log.warn(`chain is shorter than recorded (${ids.length} < ${stored.count}) — evidence was removed, rotated or truncated`);
    } else if (ids.length > stored.count) {
      ctx.log.warn(`chain grew since the last record run (${stored.count} -> ${ids.length}); root was not recomputed`);
    }
    if (firstBad) {
      ctx.log.error(`tamper evidence: chain diverges ${firstBad}`);
    } else if (ids.length === stored.count) {
      ctx.log.error('tamper evidence: root mismatch after the last stored checkpoint (tail segment)');
    }
    return 1;
  },
};

const m: Module = {
  id: 'record-merkle-chain',
  name: 'Merkle Case Chain',
  category: 'record',
  description: 'Builds a sha256 hash chain over recorded case ids and exposes `ta merkle-verify` to prove the evidence file was not reordered, extended or truncated unnoticed.',
  keywords: ['merkle', 'chain', 'sha256', 'tamper', 'integrity'],
  features: [
    { id: 'record-merkle-chain:chain-root', name: 'Chain root', description: 'On record:after computes root = sha256(prevRoot "\\n" caseId) over every case id and stores {root, count} in .ta/merkle.json.', kind: 'hook' },
    { id: 'record-merkle-chain:tamper-evidence', name: 'Tamper evidence', description: 'Any insert, delete or reorder of cases changes the root; verify localizes the first divergent segment via stored intermediate checkpoint hashes.', kind: 'detector' },
    { id: 'record-merkle-chain:verify-command', name: 'Verify command', description: '`ta merkle-verify` recomputes the chain from cases.jsonl, diffs root and count against merkle.json, and explains grown/shrunk/mismatched states (exit 1 on mismatch).', kind: 'command' },
    { id: 'record-merkle-chain:incremental-append', name: 'Incremental append', description: 'When cases were only appended, the new root extends the previously stored root over the tail ids instead of rehashing the whole prefix; shrunk files trigger a full recompute.', kind: 'hook' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    ctx.registerCommand(merkleVerifyCommand);
    ctx.on('record:after', async () => {
      try {
        const { ids } = await readIds(artifactFile(config, 'cases.jsonl'));
        const merkleFile = artifactFile(config, 'merkle.json');
        const stored = await readState(merkleFile);
        let state: ChainState;
        if (stored && stored.count <= ids.length && ids.length > 0) {
          // incremental append: extend the trusted root over newly added ids only
          const tail = ids.slice(stored.count);
          const grown = chainFrom(stored.root, tail);
          const checkpoints: Record<string, string> = { ...stored.checkpoints };
          for (const [k, v] of Object.entries(grown.checkpoints)) {
            checkpoints[String(Number(k) + stored.count)] = v;
          }
          state = { root: grown.root, count: ids.length, checkpoints, interval: grown.interval };
        } else {
          const fresh = chainFrom(genesisRoot(), ids);
          state = { root: fresh.root, count: ids.length, checkpoints: fresh.checkpoints, interval: fresh.interval };
        }
        await writeState(merkleFile, state);
        ctx.log.info(`merkle: root ${state.root.slice(0, 12)}… over ${state.count} case ids -> ${path.basename(merkleFile)}`);
      } catch (err) {
        ctx.log.warn(`record-merkle-chain failed: ${String(err)}`);
      }
    });
  },
};

export default m;
