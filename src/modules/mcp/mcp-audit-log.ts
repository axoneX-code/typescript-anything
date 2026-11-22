import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * mcp-audit-log — JSONL audit of every tools/call-shaped invocation: the
 * app:exit handler records one entry per CLI run (caller from the OS
 * identity, tool = the command name, args hashed with sha256, latency from
 * module registration to exit) into a buffer that is flushed exactly once at
 * exit into .ta/mcp-audit.jsonl. A reporter section aggregates the ledger
 * across runs: per-tool call counts, distinct callers, latency p50/max, and
 * the last args-hash prefix.
 */

interface AuditEntry { seq: number; ts: number; caller: string; tool: string; argsHash: string; latencyMs: number }

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

/** Caller identity: os user (with hostname) when discoverable, env fallback, 'unknown' otherwise. */
function callerId(): string {
  try {
    const u = os.userInfo();
    return `${u.username}@${os.hostname()}`;
  } catch {
    const env = typeof process.env['USER'] === 'string' ? process.env['USER'] : typeof process.env['USERNAME'] === 'string' ? process.env['USERNAME'] : null;
    return env !== null ? env : 'unknown';
  }
}

/** Buffered audit trail: entries are recorded in memory and appended as JSONL on flush. */
class AuditBuffer {
  private entries: AuditEntry[] = [];
  private seq = 0;

  record(tool: string, args: readonly string[], latencyMs: number, caller: string): AuditEntry {
    const argsHash = createHash('sha256').update(JSON.stringify([...args])).digest('hex').slice(0, 16);
    const entry: AuditEntry = { seq: ++this.seq, ts: Date.now(), caller, tool, argsHash, latencyMs };
    this.entries.push(entry);
    return entry;
  }

  /** Append every buffered entry to <dir>/mcp-audit.jsonl; the buffer clears only on success. */
  async flush(dir: string): Promise<number> {
    if (this.entries.length === 0) return 0;
    const file = path.join(dir, 'mcp-audit.jsonl');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.appendFile(file, this.entries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    const flushed = this.entries.length;
    this.entries = [];
    return flushed;
  }

  get pending(): number { return this.entries.length; }
}

async function readLedger(dir: string): Promise<AuditEntry[]> {
  try {
    const raw = await fsp.readFile(path.join(dir, 'mcp-audit.jsonl'), 'utf8');
    return raw.split('\n').filter((l) => l.trim() !== '').map((l) => {
      try { return JSON.parse(l) as AuditEntry; } catch { return null; }
    }).filter((e): e is AuditEntry => e !== null && typeof e['tool'] === 'string');
  } catch { return []; }
}

const auditSection: ReporterSection = {
  id: 'mcp-audit',
  title: 'MCP audit log',
  order: 830,
  description: 'Per-tool invocation audit from .ta/mcp-audit.jsonl: call counts, distinct callers, latency p50/max, and the last args-hash prefix.',
  render: async (rctx: ReportContext): Promise<string> => {
    const lines: string[] = ['### MCP audit log', ''];
    const entries = await readLedger(rctx.config.artifactsDir);
    if (entries.length === 0) {
      lines.push('_No audit ledger yet — every CLI invocation (one tools/call-shaped entry with caller, args hash, and latency) is appended to .ta/mcp-audit.jsonl at process exit._');
      lines.push('');
      return lines.join('\n');
    }
    const perTool = new Map<string, AuditEntry[]>();
    for (const e of entries) {
      const list = perTool.get(e.tool) ?? [];
      list.push(e);
      perTool.set(e.tool, list);
    }
    lines.push('| tool | calls | callers | p50 ms | max ms | last args-hash |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    const rows = [...perTool.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 15);
    for (const [tool, list] of rows) {
      const lat = list.map((e) => e.latencyMs).sort((a, b) => a - b);
      const p50 = lat[Math.floor(lat.length / 2)] ?? 0;
      const callers = new Set(list.map((e) => e.caller)).size;
      const last = list[lat.length - 1] ?? list[list.length - 1];
      lines.push(`| \`${tool}\` | ${list.length} | ${callers} | ${p50} | ${lat[lat.length - 1] ?? 0} | ${last.argsHash.slice(0, 8)} |`);
    }
    lines.push('');
    lines.push(`- **${entries.length} audited invocation(s)** across ${perTool.size} tool(s) — one JSONL entry per CLI run, written at app exit.`);
    lines.push('- Each entry carries caller (os identity), tool (command), a sha256 prefix of the serialized args, and wall-clock latency from engine registration to exit.');
    lines.push('');
    lines.push('_Source: .ta/mcp-audit.jsonl (flushed by the app:exit audit hook)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'mcp-audit-log',
  name: 'MCP Audit Log',
  category: 'mcp',
  description: 'JSONL audit of every tools/call-shaped invocation (ta runs): caller identity, tool name, a sha256 args-hash, and registration-to-exit latency, buffered in memory and flushed to .ta/mcp-audit.jsonl by the app:exit hook, with a report section aggregating calls, callers, and latency per tool.',
  keywords: ['mcp', 'audit', 'jsonl', 'caller', 'latency', 'hash'],
  features: [
    { id: 'mcp-audit-log:caller-id', name: 'Caller id', description: 'The caller is resolved from the OS identity (username@hostname via node:os) with env USER/USERNAME fallback and an explicit "unknown" floor — resolution never throws.', kind: 'hook' },
    { id: 'mcp-audit-log:args-hash', name: 'Args hash', description: 'Arguments are serialized deterministically and hashed with sha256, stored as a 16-hex prefix so the ledger proves argument identity without leaking raw values.', kind: 'hook' },
    { id: 'mcp-audit-log:latency-ms', name: 'Latency ms', description: 'Wall-clock latency is measured from module registration (engine build) to the app:exit event, i.e. the full command lifetime of the audited invocation.', kind: 'hook' },
    { id: 'mcp-audit-log:exit-flush', name: 'Exit flush', description: 'The app:exit handler records the invocation into the buffer and flushes it as one JSONL append to .ta/mcp-audit.jsonl (mkdir -p first; the buffer only clears on success; failures are swallowed so exit never breaks).', kind: 'hook' },
    { id: 'mcp-audit-log:audit-report', name: 'Audit report', description: 'A report section aggregates the ledger across runs: per-tool call counts, distinct callers, latency p50/max, and the last args-hash prefix, with an explicit empty-ledger note.', kind: 'report' },
  ],
  register(ctx) {
    const start = Date.now();
    const buffer = new AuditBuffer();
    ctx.store.set('mcp-audit-log:buffer', buffer);
    ctx.on('app:exit', async (payload) => {
      try {
        const command = isObj(payload) && typeof payload['command'] === 'string' ? payload['command'] : '(unknown)';
        buffer.record(command, process.argv.slice(2), Date.now() - start, callerId());
        await buffer.flush(ctx.config.artifactsDir);
      } catch { /* the audit trail is best-effort — never break the pipeline */ }
    });
    ctx.registerReporter(auditSection);
  },
};

export default m;
