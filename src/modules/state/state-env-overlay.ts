import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * state-env-overlay — persisted env overlay at .ta/state-env.json. A gate
 * check records the TA_* environment variables once (the overlay file),
 * computes the effective environment by layering the overlay over the live
 * env without mutating the running process, diffs the overlay against the
 * live env for drift, and redacts secret-looking keys/values everywhere.
 */

const SECRET_KEY_RE = /(secret|token|password|passwd|auth|credential|key|cert)/i;
const OPAQUE_VALUE_RE = /^[A-Za-z0-9+/_=-]{16,}$/;

function overlayPath(gctx: GateContext): string {
  return path.join(gctx.config.artifactsDir, 'state-env.json');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** redact: mask secret-shaped keys and opaque values with a sha256 fingerprint. */
function redact(key: string, value: string): string {
  if (SECRET_KEY_RE.test(key) || OPAQUE_VALUE_RE.test(value)) {
    return `***REDACTED(${createHash('sha256').update(value).digest('hex').slice(0, 8)})`;
  }
  return value;
}

async function readOverlay(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeOverlay(file: string, overlay: Record<string, unknown>): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, `${JSON.stringify(overlay, null, 2)}\n`, 'utf8');
  await fsp.rename(tmp, file);
}

const overlayCheck: GateCheck = {
  id: 'state-env-overlay:overlay',
  name: 'Env overlay drift',
  severity: 'warn',
  description: 'Records the TA_* env overlay once, layers it over the live env to compute effective values, diffs overlay vs live env for drift, and redacts secrets in every reported value.',
  async run(gctx: GateContext): Promise<CheckResult> {
    const id = 'state-env-overlay:overlay';
    try {
      const file = overlayPath(gctx);
      let overlay = await readOverlay(file);
      const details: string[] = [];
      let recorded = false;

      if (overlay === null) {
        const vars: Record<string, string> = {};
        for (const [k, v] of Object.entries(process.env)) {
          if (k.startsWith('TA_') && typeof v === 'string') vars[k] = v;
        }
        if (Object.keys(vars).length === 0) {
          return { check: id, status: 'pass', severity: 'warn', summary: 'no env overlay and no TA_* variables in the live env — nothing to layer', details: ['set a TA_* variable (e.g. TA_RETENTION) and re-run the gate to record an overlay'] };
        }
        const redactedVars: Record<string, string> = {};
        for (const [k, v] of Object.entries(vars)) redactedVars[k] = redact(k, v);
        overlay = { version: 1, recordedAt: new Date().toISOString(), vars: redactedVars };
        await writeOverlay(file, overlay);
        recorded = true;
        details.push(`record: ${Object.keys(vars).length} TA_* variable(s) captured into .ta/state-env.json (secrets stored redacted)`);
      }

      const vars = isRecord(overlay['vars']) ? overlay['vars'] : {};
      // apply: layer the overlay over a copy of the live env (the process env itself is never mutated)
      const effective: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (typeof v === 'string') effective[k] = v;
      }
      let applied = 0;
      for (const [k, v] of Object.entries(vars)) {
        if (typeof v === 'string') { effective[k] = v; applied += 1; }
      }
      // diff: drift between overlay and live env
      const drift: string[] = [];
      let redactedCount = 0;
      for (const [k, v] of Object.entries(vars)) {
        if (typeof v !== 'string') continue;
        if (redact(k, v) !== v) redactedCount += 1;
        const live = process.env[k];
        if (live === undefined) drift.push(`${k}: overlay only — not present in the live env`);
        else if (live !== v) drift.push(`${k}: live ${redact(k, live)} differs from overlay ${redact(k, v)}`);
      }

      details.push(`apply: ${applied} overlay key(s) layered over the live env copy — effective env computed without mutating the running process`);
      details.push(`redact: ${redactedCount} value(s) masked as ***REDACTED(<sha256:8>) by key pattern or opaque-value shape`);
      details.push(...drift.map((d) => `diff: ${d}`));

      const status = drift.length > 0 ? 'warn' : 'pass';
      const summary = drift.length > 0
        ? `env overlay: ${Object.keys(vars).length} var(s), ${drift.length} drift item(s) — the live env no longer matches the recorded overlay`
        : `env overlay: ${Object.keys(vars).length} var(s) recorded${recorded ? ' (this run)' : ''}, applied and verified against the live env with zero drift`;
      return { check: id, status, severity: 'warn', summary, details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'state-env-overlay',
  name: 'Env Overlay',
  category: 'state',
  description: 'A gate check that persists TA_* environment variables as a .ta/state-env.json overlay, layers it over the live env to compute effective values, diffs overlay vs live for drift, and redacts secrets in everything it reports.',
  keywords: ['env', 'overlay', 'environment', 'redaction', 'drift'],
  features: [
    { id: 'state-env-overlay:record', name: 'Record', description: 'On first run the TA_* variables are captured into .ta/state-env.json with a recordedAt stamp — already redacted, so no secret ever lands on disk.', kind: 'utility' },
    { id: 'state-env-overlay:apply', name: 'Apply', description: 'The overlay is layered over a copy of the live process env to compute the effective environment; the running process env itself is never mutated.', kind: 'utility' },
    { id: 'state-env-overlay:diff', name: 'Diff', description: 'Every overlay key is compared against the live env: overlay-only keys and value drift are listed so stale overlays surface at gate time.', kind: 'detector' },
    { id: 'state-env-overlay:redact', name: 'Redact', description: 'Secret-shaped keys (token/secret/password/auth/key) and opaque 16+ char values are masked as ***REDACTED(<8-hex sha256 fingerprint>) in all details and in the stored overlay.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(overlayCheck);
  },
};

export default m;
