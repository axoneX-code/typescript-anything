import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-crash-reporter — uncaught handler crash artifact. register() installs
 * an uncaughtException handler (only when no other listener owns it) that
 * synchronously writes a redacted .ta/crash-report.json — scrubbed message,
 * stack and argv plus a stack fingerprint — and then re-throws so Node's
 * default fatal behavior is preserved; unhandledRejection gets the same
 * treatment with re-throw routing into the uncaught path (with dedupe).
 * app:exit emits the restart hint when a crash was captured this run, and the
 * report section summarizes handler state plus the on-disk artifact.
 */

const REDACTORS: ReadonlyArray<{ re: RegExp; out: string }> = [
  { re: /\b[Bb]earer\s+[A-Za-z0-9\-._~+/]+=*/g, out: '[REDACTED-BEARER]' },
  { re: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}/g, out: '[REDACTED-JWT]' },
  { re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, out: '[REDACTED-AWS-KEY]' },
  { re: /\b(password|secret|token|api[_-]?key)\b\s*[:=]\s*["'][^"'\n]{4,}["']/gi, out: '[REDACTED-SECRET]' },
];

function redactText(s: string): string {
  let text = s;
  for (const r of REDACTORS) text = text.replace(r.re, r.out);
  return text;
}

function fingerprint(err: Error): string {
  const lines = (err.stack ?? err.message).split('\n').filter((l) => l.trim()).slice(0, 3).join('\n');
  return createHash('sha1').update(lines).digest('hex').slice(0, 16);
}

const m: Module = {
  id: 'observ-crash-reporter',
  name: 'Crash Reporter',
  category: 'observ',
  description: 'Captures uncaught exceptions and unhandled rejections into a redacted crash artifact (.ta/crash-report.json) without swallowing the crash, and surfaces a restart hint plus the last crash state in the report.',
  keywords: ['crash', 'uncaught', 'unhandled-rejection', 'artifact', 'redaction', 'observability'],
  features: [
    { id: 'observ-crash-reporter:uncaught-intercept', name: 'Uncaught intercept', description: 'Installs uncaughtException/unhandledRejection handlers only when no other listener owns the signal; the uncaught handler writes the artifact and re-throws, the rejection handler records then re-throws so it routes through the uncaught path (a WeakSet dedupes the double visit).', kind: 'hook' },
    { id: 'observ-crash-reporter:crash-artifact', name: 'Crash artifact', description: 'Writes .ta/crash-report.json synchronously (mkdir + writeFileSync — no async work pending a fatal exit) with kind, ts, redacted message and stack, sha1 stack fingerprint, node version, pid and redacted argv.', kind: 'hook' },
    { id: 'observ-crash-reporter:stack-redact', name: 'Stack redaction', description: 'Message, every stack line and each argv entry are scrubbed for bearer tokens, JWTs, AWS-style keys and secret assignments before touching disk; the artifact documents its own redaction policy.', kind: 'policy' },
    { id: 'observ-crash-reporter:restart-hint', name: 'Restart hint', description: 'On app:exit, a captured crash logs the artifact path and a concrete restart hint (rerun; if intermittent, `ta record` the failing unit); the report section also renders the last on-disk crash artifact.', kind: 'hook' },
  ],
  register(ctx) {
    const crashFile = path.join(ctx.config.artifactsDir, 'crash-report.json');
    const state = { installed: false, rejections: false, captured: 0 };
    const seen = new WeakSet<object>();

    function writeArtifact(err: unknown, kind: string): void {
      try {
        const e = err instanceof Error ? err : new Error(String(err));
        mkdirSync(path.dirname(crashFile), { recursive: true });
        const doc = {
          kind,
          ts: new Date().toISOString(),
          message: redactText(e.message),
          stack: (e.stack ?? '').split('\n').map((l) => redactText(l)).join('\n'),
          stackFingerprint: fingerprint(e),
          nodeVersion: process.version,
          pid: process.pid,
          argv: process.argv.map((a) => redactText(a)),
          redaction: 'message, stack and argv scrubbed for bearer/jwt/aws-key/secret-assign patterns',
          hint: 'rerun the same command; if the crash is intermittent, `ta record` the failing unit to capture evidence, then `ta doctor` to validate the module surface.',
        };
        writeFileSync(crashFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
        state.captured++;
      } catch {
        // a crash handler must never throw
      }
    }

    try {
      if (process.listenerCount('uncaughtException') === 0) {
        process.on('uncaughtException', (err: unknown) => {
          if (err !== null && typeof err === 'object') {
            if (seen.has(err as object)) return; // already recorded on the rejection path
            seen.add(err as object);
          }
          writeArtifact(err, 'uncaughtException');
          throw err; // re-throw: Node's default fatal behavior is preserved
        });
        state.installed = true;
      }
      if (process.listenerCount('unhandledRejection') === 0) {
        process.on('unhandledRejection', (reason: unknown) => {
          if (reason !== null && typeof reason === 'object') seen.add(reason as object);
          writeArtifact(reason, 'unhandledRejection');
          throw reason; // routes through the uncaught path instead of being swallowed
        });
        state.rejections = true;
      }
    } catch {
      // installing signal handlers is best-effort
    }

    ctx.on('app:exit', () => {
      try {
        if (state.captured > 0) {
          ctx.log.warn(`crash-reporter: ${state.captured} crash(es) captured this run — artifact at ${crashFile}`);
          ctx.log.warn('crash-reporter: restart hint — rerun the same command; if intermittent, record the failing unit with `ta record`');
        }
      } catch {
        // hint logging is best-effort
      }
    });

    const section: ReporterSection = {
      id: 'observ-crash-reporter',
      title: 'Crash safety',
      order: 900,
      description: 'Uncaught handler state and the last crash artifact (.ta/crash-report.json).',
      render: async (rctx) => {
        try {
          const file = path.join(rctx.config.artifactsDir, 'crash-report.json');
          const out = ['### Crash safety', ''];
          out.push(`- uncaught handler: ${state.installed ? 'installed (writes artifact, then re-throws)' : 'not installed — another listener already owns uncaughtException'}`);
          out.push(`- rejection handler: ${state.rejections ? 'installed (records, then re-throws into the uncaught path)' : 'not installed — another listener already owns unhandledRejection'}`);
          out.push(`- redaction: ${REDACTORS.length} patterns over message, stack and argv`);
          let last: Record<string, unknown> | null = null;
          try {
            last = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
          } catch { /* no crash artifact — clean runs */ }
          if (last === null) {
            out.push('- last crash: none — no .ta/crash-report.json on disk');
          } else {
            out.push(`- last crash: **${String(last['kind'] ?? '?')}** at ${String(last['ts'] ?? '?')} — \`${String(last['message'] ?? '').slice(0, 120)}\``);
            out.push(`- fingerprint: \`${String(last['stackFingerprint'] ?? '?')}\` — restart hint: ${String(last['hint'] ?? 'rerun the failing command')}`);
          }
          out.push(`- crashes captured this run: ${state.captured}`);
          out.push('');
          return out.join('\n');
        } catch (err) {
          return `_Crash safety render failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
