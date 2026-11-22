import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module, ModuleContext } from '../../types.js';

/**
 * ci-flake-quarantine — a gate check that detects flake-shaped failures in
 * the replay diff (timeouts plus flaky fingerprints like ECONNRESET or
 * EAI_AGAIN in the reason), retries them against a budget tracked in
 * <artifactsDir>/quarantine.json, and quarantines any case that keeps
 * flaking past the budget — reporting the whole ledger every run.
 */

const FLAKY_RE = /timeout|timed out|ECONN|EAI_AGAIN|ENOTFOUND|ECONNRESET|EPIPE|aborted|SIGTERM|sporadic|flaky|retry/i;

type QuarantineEntry = {
  id: string;
  unit: string;
  fingerprint: string;
  firstSeen: string;
  lastSeen: string;
  attempts: number;
  budget: number;
  state: 'retrying' | 'quarantined';
  reason: string;
};

type Manifest = { version: number; updatedAt: string; entries: QuarantineEntry[] };

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'warn', summary, details };
}

function manifestPath(gctx: GateContext): string {
  const artDir = path.isAbsolute(gctx.config.artifactsDir) ? gctx.config.artifactsDir : path.join(gctx.projectRoot, gctx.config.artifactsDir);
  return path.join(artDir, 'quarantine.json');
}

function budgetFrom(raw: Record<string, unknown>): number {
  const ci = raw['ci'];
  const cfg = typeof ci === 'object' && ci !== null && !Array.isArray(ci) ? (ci as Record<string, unknown>) : {};
  const n = cfg['flakeRetries'];
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 10 ? Math.floor(n) : 3;
}

const m: Module = {
  id: 'ci-flake-quarantine',
  name: 'Flake Quarantine',
  category: 'ci',
  description: 'A gate check that detects flake-shaped replay failures, retries them against a persisted attempt budget, and quarantines persistent flakes with a full report.',
  keywords: ['flaky', 'quarantine', 'retry', 'tests', 'diff', 'flakes'],
  features: [
    { id: 'ci-flake-quarantine:detect', name: 'Flake detect', description: 'Flags diff cases with status timeout, or error/divergent whose reason matches the flaky fingerprint regex (ECONNRESET, EAI_AGAIN, ENOTFOUND, EPIPE, aborted, SIGTERM, sporadic, flaky, retry).', kind: 'detector' },
    { id: 'ci-flake-quarantine:retry', name: 'Retry budget', description: 'Every re-observed case increments its attempts counter in <artifactsDir>/quarantine.json against the ci.flakeRetries budget (default 3) — retries persist across runs instead of restarting.', kind: 'policy' },
    { id: 'ci-flake-quarantine:quarantine', name: 'Quarantine', description: 'Once attempts reach the budget, the case flips to state quarantined; its id is published to the store (ci-flake-quarantine:quarantined) so other modules can exclude it from hard failures.', kind: 'policy' },
    { id: 'ci-flake-quarantine:report', name: 'Ledger report', description: 'Every run reports detected flakes, per-case attempt counts vs budget, the quarantined set, and the manifest path — the check degrades to a warn, never a hard gate failure.', kind: 'report' },
  ],
  register(ctx: ModuleContext) {
    const store = ctx.store;
    const check: GateCheck = {
      id: 'ci-flake-quarantine:flake-policy',
      name: 'Flake quarantine policy',
      severity: 'warn',
      description: 'Detects flaky replay failures, retries against a persisted budget, quarantines persistent flakes, and reports the ledger.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'ci-flake-quarantine:flake-policy';
        try {
          const budget = budgetFrom(gctx.config.raw);
          const cases = gctx.artifacts.diff?.cases ?? [];
          const candidates = cases.filter(
            (c) => c.status === 'timeout' || ((c.status === 'error' || c.status === 'divergent') && FLAKY_RE.test(c.reason ?? '')),
          );
          const file = manifestPath(gctx);
          let manifest: Manifest = { version: 1, updatedAt: new Date().toISOString(), entries: [] };
          try {
            const parsed = JSON.parse(await fsp.readFile(file, 'utf8')) as Manifest;
            if (parsed && Array.isArray(parsed.entries)) manifest = parsed;
          } catch {
            /* absent or unreadable manifest — start a fresh ledger */
          }
          const now = new Date().toISOString();
          const quarantined: string[] = [];
          for (const c of candidates) {
            let entry = manifest.entries.find((e) => e.id === c.id);
            if (!entry) {
              entry = {
                id: c.id,
                unit: c.unit,
                fingerprint: `${c.status}:${(c.reason ?? '').slice(0, 60)}`,
                firstSeen: now,
                lastSeen: now,
                attempts: 0,
                budget,
                state: 'retrying',
                reason: c.reason ?? c.status,
              };
              manifest.entries.push(entry);
            }
            entry.lastSeen = now;
            entry.attempts += 1;
            entry.budget = budget;
            entry.reason = c.reason ?? c.status;
            if (entry.attempts >= budget) {
              entry.state = 'quarantined';
              quarantined.push(entry.id);
            }
          }
          manifest.updatedAt = now;
          try {
            await fsp.mkdir(path.dirname(file), { recursive: true });
            await fsp.writeFile(file, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
          } catch (err) {
            return res(id, 'warn', `flake ledger detected ${candidates.length} case(s) but the manifest write failed (${err instanceof Error ? err.message : String(err)})`, []);
          }
          try {
            store.set('ci-flake-quarantine:quarantined', manifest.entries.filter((e) => e.state === 'quarantined').map((e) => e.id));
          } catch {
            /* store unavailable — the report below still lists the quarantined ids */
          }
          const details: string[] = [
            `detected: ${candidates.length} flake-shaped failure(s) this run (timeout class or flaky fingerprint in the diff reason)`,
            ...manifest.entries.slice(0, 10).map((e) => `case ${e.id} (unit '${e.unit}') — attempt ${e.attempts}/${e.budget} → ${e.state} (fingerprint: ${e.fingerprint})`),
            `quarantined: ${quarantined.length}${quarantined.length > 0 ? ` — ${quarantined.slice(0, 8).join(', ')}` : ''}`,
            `retry policy: budget ${budget} per case (ci.flakeRetries); quarantined cases are excluded from hard gate failures and reported here`,
            `manifest: ${path.relative(gctx.projectRoot, file).replaceAll('\\', '/') || 'quarantine.json'} (${manifest.entries.length} tracked)`,
          ];
          const status: CheckResult['status'] = candidates.length > 0 || quarantined.length > 0 ? 'warn' : 'pass';
          return res(id, status, `${candidates.length} flake-shaped failure(s) detected; ${quarantined.length} quarantined of ${manifest.entries.length} tracked`, details);
        } catch (err) {
          return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
