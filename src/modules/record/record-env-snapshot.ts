import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

/** Names whose values stay redacted even when recording is explicitly opted in. */
const ALWAYS_REDACTED =
  /(secret|token|password|passwd|credential|private[_-]?key|api[_-]?key|auth|session|cookie|signature)/i;

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

async function readJsonQuiet(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const m: Module = {
  id: 'record-env-snapshot',
  name: 'Environment Snapshot',
  category: 'record',
  description: 'Captures the process.env variable NAMES at record:before with values redacted (real values only under TA_ENV_RECORD=1) and writes a diff-ready, fingerprinted snapshot to .ta/env.json.',
  keywords: ['env', 'snapshot', 'redaction', 'reproducibility'],
  features: [
    { id: 'record-env-snapshot:env-names', name: 'Env names', description: 'Records the sorted list of process.env variable names present at the moment recording starts.', kind: 'hook' },
    { id: 'record-env-snapshot:value-redaction', name: 'Value redaction', description: 'Every value is stored as "<redacted>"; names matching secret/token/password/key patterns are redacted even when value recording is opted in.', kind: 'policy' },
    { id: 'record-env-snapshot:optin-values', name: 'Opt-in values', description: 'TA_ENV_RECORD=1 records real values for non-secret variables so evidence can be reproduced in controlled environments.', kind: 'policy' },
    { id: 'record-env-snapshot:diff-ready', name: 'Diff ready', description: 'Stores a sha256 fingerprint over names+redacted values plus added/removed name diffs against the previous snapshot, so environment drift between runs is detectable.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.on('record:before', async () => {
      try {
        const names = Object.keys(process.env).sort();
        const optIn = process.env['TA_ENV_RECORD'] === '1';
        const vars: Record<string, string> = {};
        for (const name of names) {
          const value = process.env[name] ?? '';
          vars[name] = optIn && !ALWAYS_REDACTED.test(name) ? value : '<redacted>';
        }
        const fingerprint = createHash('sha256')
          .update(names.map((n) => `${n}=${vars[n]}`).join('\n'))
          .digest('hex');
        const file = artifactFile(ctx.config, 'env.json');
        const prev = await readJsonQuiet(file);
        const prevNames = prev && Array.isArray(prev['names']) ? (prev['names'] as unknown[]).map(String) : [];
        const prevSet = new Set(prevNames);
        const curSet = new Set(names);
        const added = names.filter((n) => !prevSet.has(n));
        const removed = prevNames.filter((n) => !curSet.has(n));
        const snapshot = {
          snapshotAt: new Date().toISOString(),
          optIn,
          count: names.length,
          names,
          vars,
          fingerprint,
          diff: prev ? { added, removed, unchangedCount: names.length - added.length } : null,
        };
        await writeJsonAtomic(file, snapshot);
        ctx.log.info(
          `env snapshot: ${names.length} variables (${optIn ? 'values recorded' : 'values redacted'}) -> ${path.basename(file)}`,
        );
      } catch (err) {
        ctx.log.warn(`record-env-snapshot failed: ${String(err)}`);
      }
    });
  },
};

export default m;
