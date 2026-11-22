import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * observ-exporters — batched, retrying export sinks exercised by a gate check.
 * The check builds a JSONL file sink (.ta/exports/gate-export.jsonl) and, when
 * raw.observ.exportUrl is configured, a POST fetch sink with timeout; it
 * enqueues real environment/config/artifact records, flushes them in batches
 * of raw.observ.batchSize with exponential-backoff retry, then verifies the
 * flushed line count matches the queue.
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type Send = (batch: unknown[]) => Promise<{ ok: boolean; error?: string }>;

function fileSink(file: string): Send {
  return async (batch) => {
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true });
      await fsp.appendFile(file, batch.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  };
}

function fetchSink(url: string, timeoutMs: number): Send {
  return async (batch) => {
    if (typeof fetch !== 'function') return { ok: false, error: 'global fetch unavailable' };
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ records: batch }),
        signal: ac.signal,
      });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: errText(err) };
    } finally {
      clearTimeout(timer);
    }
  };
}

/** Exponential-backoff retry: up to `attempts` tries, delay baseMs * 2^(n-1). */
async function withRetry(fn: () => Promise<{ ok: boolean; error?: string }>, attempts: number, baseMs: number): Promise<{ ok: boolean; error?: string; used: number }> {
  let last: { ok: boolean; error?: string } = { ok: false, error: 'no attempt made' };
  let used = 0;
  for (let i = 0; i < attempts; i++) {
    used++;
    last = await fn();
    if (last.ok) return { ...last, used };
    if (i < attempts - 1) await sleep(baseMs * 2 ** i);
  }
  return { ...last, used };
}

/** Buffers records and drains them in batchSize chunks through the sink. */
class BatchQueue {
  private readonly queue: unknown[] = [];
  constructor(private readonly send: Send, private readonly batchSize: number, private readonly attempts: number) {}
  push(rec: unknown): void { this.queue.push(rec); }
  get depth(): number { return this.queue.length; }
  async flush(baseMs: number): Promise<{ batches: number; sent: number; attempts: number; errors: string[] }> {
    const errors: string[] = [];
    let batches = 0, sent = 0, attempts = 0;
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.batchSize);
      const res = await withRetry(() => this.send(batch), this.attempts, baseMs);
      attempts += res.used;
      batches++;
      if (res.ok) sent += batch.length;
      else errors.push(res.error ?? 'unknown sink error');
    }
    return { batches, sent, attempts, errors };
  }
}

const m: Module = {
  id: 'observ-exporters',
  name: 'Exporters',
  category: 'observ',
  description: 'Exercises batched, retrying export sinks during gate runs: a JSONL file sink plus an optional HTTP endpoint sink, flushed in configurable batches with exponential backoff and verified by flushed line count.',
  keywords: ['export', 'sinks', 'batching', 'retry', 'backoff', 'observability'],
  features: [
    { id: 'observ-exporters:file-sink', name: 'File sink', description: 'The gate check appends batched JSONL records to .ta/exports/gate-export.jsonl and verifies the flushed non-empty line count equals the queued record count.', kind: 'check' },
    { id: 'observ-exporters:fetch-sink', name: 'Fetch sink', description: 'When raw.observ.exportUrl is set, batches POST as { records } via the global fetch with an AbortController timeout; dormancy (no URL configured) is reported explicitly, failure degrades to warn.', kind: 'check' },
    { id: 'observ-exporters:batch-flush', name: 'Batch flush', description: 'The queue drains in chunks of raw.observ.batchSize (default 4) — records are real environment, config and artifact-listing rows, and the flush reports batch count and depth 0 afterwards.', kind: 'check' },
    { id: 'observ-exporters:retry-backoff', name: 'Retry backoff', description: 'Every send is wrapped in withRetry: up to raw.observ.retries attempts (default 2) with baseMs * 2^(n-1) backoff between failures; total attempts land in the check details.', kind: 'utility' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'observ-exporters:sinks',
      name: 'Exporter sinks',
      severity: 'warn',
      description: 'Flushes a real batch through the file (and configured endpoint) export sinks with retry and verifies integrity.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'observ-exporters:sinks';
        try {
          const raw = gctx.config.raw['observ'];
          const opts = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
          const batchSize = typeof opts['batchSize'] === 'number' && opts['batchSize'] >= 1 ? Math.floor(opts['batchSize']) : 4;
          const attempts = typeof opts['retries'] === 'number' && opts['retries'] >= 1 ? Math.floor(opts['retries']) : 2;
          const exportUrl = typeof opts['exportUrl'] === 'string' && opts['exportUrl'] ? opts['exportUrl'] : null;

          const file = path.join(gctx.config.artifactsDir, 'exports', 'gate-export.jsonl');
          try { await fsp.rm(file, { force: true }); } catch { /* fresh artifact per gate run */ }

          const records: Array<Record<string, unknown>> = [
            { kind: 'env', ts: new Date().toISOString(), node: process.version, platform: process.platform, pid: process.pid },
            { kind: 'config', artifactsDir: gctx.config.artifactsDir, batchSize, retries: attempts },
          ];
          let artifactCount = 0;
          try {
            for (const rel of gctx.listFiles('.', (rel) => rel.startsWith('.ta/') && rel.endsWith('.json'))) {
              records.push({ kind: 'artifact', name: rel });
              artifactCount++;
              if (artifactCount >= 16) break;
            }
          } catch { /* listing is best-effort context */ }

          const queue = new BatchQueue(fileSink(file), batchSize, attempts);
          for (const rec of records) queue.push(rec);
          const flushed = await queue.flush(100);

          let flushedLines = 0;
          try {
            const text = await fsp.readFile(file, 'utf8');
            flushedLines = text.split('\n').filter((l) => l.trim()).length;
          } catch { /* sink write failed — line count stays 0 */ }

          const details = [
            `file sink: ${flushed.sent}/${records.length} records in ${flushed.batches} batches (${flushed.attempts} attempts), ${flushedLines} lines on disk`,
            `endpoint sink: ${exportUrl ? 'configured' : 'dormant (raw.observ.exportUrl not set)'}${exportUrl ? '' : ' — POST path exercised only when a URL is present'}`,
          ];
          let endpointNote = '';
          if (exportUrl !== null) {
            const epQueue = new BatchQueue(fetchSink(exportUrl, 2000), batchSize, attempts);
            for (const rec of records) epQueue.push(rec);
            const ep = await epQueue.flush(100);
            details.push(`endpoint flush: ${ep.sent}/${records.length} records, ${ep.attempts} attempts${ep.errors.length ? ` — errors: ${ep.errors.slice(0, 2).join('; ')}` : ''}`);
            endpointNote = ep.errors.length ? ` endpoint reported: ${ep.errors[0]}` : ' endpoint accepted the batch';
          }
          if (queue.depth !== 0) {
            return { check: id, status: 'fail', severity: 'warn', summary: `queue not drained (${queue.depth} left)`, details };
          }
          if (flushed.sent !== records.length || flushedLines !== records.length) {
            return { check: id, status: 'fail', severity: 'warn', summary: `file sink lost records: sent ${flushed.sent}, lines ${flushedLines}, expected ${records.length}`, details };
          }
          return { check: id, status: 'pass', severity: 'warn', summary: `export sinks verified: ${records.length} records, ${flushed.batches} batches, ${flushed.attempts} attempts${endpointNote}`, details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${errText(err)}`, details: [] };
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
