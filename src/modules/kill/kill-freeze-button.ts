import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * kill-freeze-button — the global freeze file (.ta/kill-freeze.json) is
 * honored instantly: every gate run re-reads it from disk (no caching, no
 * reload ceremony), and while it exists with a live reason + optional expiry
 * the gate fails, blocking everything. Expired leftovers warn loudly.
 */

interface FreezeFile {
  reason?: string;
  by?: string;
  expiresAt?: string | null;
}

function freezePath(artifactsDir: string): string {
  return path.join(artifactsDir, 'kill-freeze.json');
}

async function readFreeze(file: string): Promise<{ state: 'absent' | 'present' | 'broken'; reason: string; by: string; expiresAt: number | null; raw?: string }> {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    try {
      const parsed = JSON.parse(raw) as FreezeFile;
      const reason = typeof parsed.reason === 'string' && parsed.reason.trim() !== '' ? parsed.reason.trim() : '(no reason written)';
      const by = typeof parsed.by === 'string' && parsed.by.trim() !== '' ? parsed.by.trim() : 'unknown';
      const expiresAt = typeof parsed.expiresAt === 'string' ? Date.parse(parsed.expiresAt) : null;
      return { state: 'present', reason, by, expiresAt: Number.isNaN(expiresAt as number) ? null : expiresAt };
    } catch {
      return { state: 'broken', reason: '', by: '', expiresAt: null, raw: raw.slice(0, 120) };
    }
  } catch {
    return { state: 'absent', reason: '', by: '', expiresAt: null };
  }
}

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

const freezeCheck: GateCheck = {
  id: 'kill-freeze-button:freeze',
  name: 'Global freeze file',
  severity: 'error',
  description: 'Fails the gate whenever the freeze file exists and is live (reason + optional expiry); it is re-read from disk on every run so creating or removing it is honored instantly.',
  run(gctx: GateContext): Promise<CheckResult> {
    const id = 'kill-freeze-button:freeze';
    return (async (): Promise<CheckResult> => {
      try {
        const file = freezePath(gctx.config.artifactsDir);
        const f = await readFreeze(file); // hot check: fresh stat + read each run, nothing cached
        const now = Date.now();

        if (f.state === 'absent') {
          return res(id, 'pass', 'error', 'no freeze file — releases may proceed', [`freeze button disarmed; touch ${path.join(gctx.config.artifactsDir, 'kill-freeze.json')} with {"reason":"...","by":"..."} to freeze everything`]);
        }
        if (f.state === 'broken') {
          return res(id, 'fail', 'error', 'freeze file exists but is not valid JSON — failing closed', [`content head: ${f.raw ?? ''}`, 'fix or delete .ta/kill-freeze.json; a broken freeze is treated as an active freeze']);
        }

        const expires = f.expiresAt !== null && f.expiresAt !== undefined ? f.expiresAt : null;
        const live = expires === null || expires > now;
        const expiryText = expires === null ? 'no expiry (manual lift required)' : new Date(expires).toISOString();

        if (!live) {
          return res(id, 'fail', 'warn', 'freeze file is expired — remove it or re-arm it', [
            `reason: ${f.reason} (by ${f.by})`,
            `expired at ${expiryText}`,
            `stale freeze files keep showing up in every gate run until deleted: ${path.relative(gctx.config.root, file)}`,
          ]);
        }
        return res(id, 'fail', 'error', `FROZEN — ${f.reason} (by ${f.by}, ${expiryText})`, [
          `the freeze file blocks all gate decisions while it exists: ${path.relative(gctx.config.root, file)}`,
          `expiry: ${expiryText}${expires !== null ? ` (${Math.max(0, Math.round((expires - now) / 1000))}s remaining)` : ''}`,
          'lift the freeze by deleting the file (rm .ta/kill-freeze.json) — removal is honored instantly on the next gate run',
        ]);
      } catch (err) {
        return res(id, 'fail', 'error', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
      }
    })();
  },
};

const m: Module = {
  id: 'kill-freeze-button',
  name: 'Freeze Button',
  category: 'kill',
  description: 'Gate check honoring the global freeze file .ta/kill-freeze.json instantly: while present with a live reason (and optional expiry) every gate run fails, expired leftovers warn, and a malformed file fails closed.',
  keywords: ['freeze', 'halt', 'global', 'kill', 'expiry', 'button'],
  features: [
    { id: 'kill-freeze-button:freeze-file', name: 'Freeze file', description: 'A single .ta/kill-freeze.json file with {reason, by, expiresAt} acts as the global stop button; one gate check reads it for everyone.', kind: 'check' },
    { id: 'kill-freeze-button:hot-check', name: 'Hot check', description: 'The file is stat-ed and re-read from disk on every gate run with no caching, so creating or deleting it is honored on the very next check — mid-pipeline freezes included.', kind: 'check' },
    { id: 'kill-freeze-button:freeze-reason', name: 'Freeze reason', description: 'The freeze reports who froze and why (reason and by fields, with explicit defaults when omitted) so the blocked gate output is actionable, not mysterious.', kind: 'check' },
    { id: 'kill-freeze-button:freeze-expiry', name: 'Freeze expiry', description: 'Optional expiresAt lets a freeze lift itself after a deadline; expired files fail as a stale-leftover warning (severity warn) instead of silently disappearing.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerCheck(freezeCheck);
    } catch (err) {
      ctx.log.warn(`kill-freeze-button registration failed: ${String(err)}`);
    }
  },
};

export default m;
