import type { Module, PortTransform } from '../../types.js';

/**
 * swap-gradual-imports — percentage-based import routing helper. A stable
 * FNV-1a hash of the file's stable key (path + unit) lands in a 0-99
 * bucket; buckets below the rollout percent route to the port, the rest
 * stay on the original. The decision is emitted inside a reversible marker
 * block as a compiled audit object (taRolloutAudit), and the transform
 * logs the same decision so the rollout is auditable file-by-file.
 */

const MARKER_ID = 'swap-gradual-imports:rollout';

function markBegin(id: string): string { return `// >>> typescript-anything: ${id} >>>`; }
function markEnd(id: string): string { return `// <<< typescript-anything: ${id} <<<`; }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** percent from config (swap.rolloutPercent / swap-rollout-percent), clamped to 0..100, default 0 (original-only, safe default). */
function readPercent(raw: Record<string, unknown>): number {
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  const candidates = [swap?.['rolloutPercent'], raw['swap-rollout-percent']];
  for (const c of candidates) {
    if (typeof c === 'number' && Number.isFinite(c)) {
      return Math.min(100, Math.max(0, Math.floor(c)));
    }
  }
  return 0;
}

/** hash: 32-bit FNV-1a — pure string function, so the same key always hashes to the same bucket (stable). */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Gradual import router',
  description:
    'Appends a marker-wrapped rollout block: an FNV-1a hash of the stable file key picks a 0-99 bucket, buckets under the rollout percent route to the port, and an exported audit object records the decision; idempotent.',
  transform(source, evidence, ctx) {
    if (source.includes(markBegin(MARKER_ID))) {
      ctx.log.debug(`swap-gradual-imports: '${evidence.file}' already has a rollout block — skipped (idempotent)`);
      return source;
    }
    const percent = readPercent(ctx.config.raw);
    const key = `${evidence.file}#${evidence.unit}`; // stable: same file+unit -> same key on every run
    const bucket = fnv1a(key) % 100;
    const routed = bucket < percent ? 'port' : 'original';
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    const my = (s: string): string => (nl === '\r\n' ? `${s}\r` : s);
    const lead = source === '' || source.endsWith('\n') ? '' : nl;

    const body: string[] = [
      my(`// rollout: percent=${percent} key='${key}' bucket=${bucket} routed=${routed} (stable: the key always hashes to this bucket)`),
      my(`// routing: consumers branch on taRolloutAudit.routed === 'port' to import the port; percent=0 keeps every file on the original`),
      my(`const taRolloutPercent = ${percent};`),
      my(`const taRolloutKey = '${key}';`),
      my(`const taRolloutHash = (s: string): number => { // hash: 32-bit FNV-1a over the stable key`),
      my(`  let h = 0x811c9dc5;`),
      my(`  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }`),
      my(`  return h >>> 0;`),
      my(`};`),
      my(`const taRolloutBucket = taRolloutHash(taRolloutKey) % 100;`),
      my(`const taRolloutUsePort = taRolloutBucket < taRolloutPercent;`),
      my(`export const taRolloutAudit = { percent: taRolloutPercent, key: taRolloutKey, bucket: taRolloutBucket, routed: taRolloutUsePort ? 'port' : 'original' } as const; // audit`),
    ];
    const out = `${source}${lead}${markBegin(MARKER_ID)}${nl}${body.join(nl)}${nl}${markEnd(MARKER_ID)}${nl}`;
    ctx.log.info(`swap-gradual-imports: '${evidence.file}' rollout audit: percent=${percent} bucket=${bucket} routed=${routed} (hash-stable)`);
    return out;
  },
};

const m: Module = {
  id: 'swap-gradual-imports',
  name: 'Gradual Imports',
  category: 'swap',
  description: 'Percentage-based import routing: a stable FNV-1a hash of each file key assigns a 0-99 bucket, buckets under the configured rollout percent route to the port, and every decision is emitted as an auditable marker block.',
  keywords: ['rollout', 'gradual', 'percent', 'hash', 'routing'],
  features: [
    { id: 'swap-gradual-imports:percent', name: 'Percent', description: 'The rollout percent comes from swap.rolloutPercent (0-100, default 0 = everyone stays on the original — the safe default) and is clamped before use.', kind: 'policy' },
    { id: 'swap-gradual-imports:hash', name: 'Hash', description: 'A 32-bit FNV-1a hash of the stable file key assigns each file a 0-99 bucket; both the transform and the emitted code use the identical implementation.', kind: 'utility' },
    { id: 'swap-gradual-imports:stable', name: 'Stable', description: 'The key is <file>#<unit> and the hash is pure, so re-running the pipeline never re-rolls a file — the same key always lands in the same bucket.', kind: 'policy' },
    { id: 'swap-gradual-imports:audit', name: 'Audit', description: 'Every file gets an exported taRolloutAudit object (percent, key, bucket, routed) plus a logged decision line, so a rollout can be reconstructed exactly.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
