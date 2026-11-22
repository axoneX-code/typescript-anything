import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * mcp-progress-notifications — progress bookkeeping for long-running tools:
 * a token-keyed ProgressSink turns record:case / replay:case pipeline events
 * into protocol-shaped notifications/progress frames ({progressToken, progress,
 * total}), throttled to one frame per 250ms (completion always emits), with
 * cancellation: a replay case whose unit is missing cancels that unit's
 * token and every later tick is dropped and counted. Frames are journaled to
 * .ta/mcp-progress.jsonl and a reporter section renders the ledger.
 */

const THROTTLE_MS = 250;

interface TokenState { total: number; progress: number; ticks: number; emitted: number; lastEmitAt: number; cancelled: boolean }

class ProgressSink {
  private readonly tokens = new Map<string, TokenState>();
  cancelled = 0;
  dropped = 0;

  private state(token: string, total: number): TokenState {
    let st = this.tokens.get(token);
    if (st === undefined) { st = { total, progress: 0, ticks: 0, emitted: 0, lastEmitAt: 0, cancelled: false }; this.tokens.set(token, st); }
    return st;
  }

  cancel(token: string): boolean {
    const st = this.tokens.get(token);
    if (st === undefined) return false;
    if (!st.cancelled) { st.cancelled = true; this.cancelled++; }
    return true;
  }

  /** One progress tick; returns the notifications/progress frame to emit or null when throttled/cancelled. */
  tick(token: string, total = 0): Record<string, unknown> | null {
    const st = this.state(token, total);
    if (st.cancelled) { this.dropped++; return null; }
    st.ticks++;
    st.progress++;
    const now = Date.now();
    const complete = st.total > 0 && st.progress >= st.total;
    if (now - st.lastEmitAt >= THROTTLE_MS || complete) {
      st.lastEmitAt = now;
      st.emitted++;
      const params: Record<string, unknown> = { progressToken: token, progress: st.progress };
      if (st.total > 0) params['total'] = st.total;
      return { ts: now, jsonrpc: '2.0', method: 'notifications/progress', params };
    }
    return null;
  }

  snapshot(): { token: string; progress: number; total: number; ticks: number; emitted: number; cancelled: boolean }[] {
    return [...this.tokens.entries()].map(([token, st]) => ({ token, progress: st.progress, total: st.total, ticks: st.ticks, emitted: st.emitted, cancelled: st.cancelled }));
  }
}

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

const progressSection: ReporterSection = {
  id: 'mcp-progress',
  title: 'MCP progress notifications',
  order: 820,
  description: 'Per-token progress ledger from .ta/mcp-progress.jsonl: last progress, totals, emitted frames, and cancellations.',
  render: async (rctx: ReportContext): Promise<string> => {
    const file = path.join(rctx.config.artifactsDir, 'mcp-progress.jsonl');
    const lines: string[] = ['### MCP progress notifications', ''];
    let frames: Record<string, unknown>[] = [];
    try {
      const raw = await fsp.readFile(file, 'utf8');
      frames = raw.split('\n').filter((l) => l.trim() !== '').map((l) => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return {}; } });
    } catch { /* no ledger yet */ }
    if (!frames.length) {
      lines.push('_No progress ledger — run `ta record` or `ta replay` to produce notifications/progress frames in .ta/mcp-progress.jsonl._');
      lines.push('');
      return lines.join('\n');
    }
    const perToken = new Map<string, { progress: number; total?: number; emitted: number }>();
    for (const f of frames) {
      const p = isObj(f['params']) ? f['params'] : {};
      const token = typeof p['progressToken'] === 'string' ? p['progressToken'] : '(unknown)';
      const cur = perToken.get(token) ?? { progress: 0, total: undefined, emitted: 0 };
      cur.progress = typeof p['progress'] === 'number' ? p['progress'] : cur.progress;
      cur.total = typeof p['total'] === 'number' ? p['total'] : cur.total;
      cur.emitted++;
      perToken.set(token, cur);
    }
    lines.push('| progress token | last progress | total | emitted frames |');
    lines.push('| --- | --- | --- | --- |');
    for (const [token, v] of [...perToken.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, 20)) {
      lines.push(`| \`${token}\` | ${v.progress} | ${v.total ?? '—'} | ${v.emitted} |`);
    }
    lines.push('');
    lines.push(`- **${frames.length} notifications/progress frames** journaled across ${perToken.size} token(s); ticks are throttled to one frame per ${THROTTLE_MS}ms with completion always emitted.`);
    lines.push(`- Cancellation: a replay case whose unit is missing cancels that unit's token — later ticks are dropped, and dropped ticks are visible in \`ta doctor\`-style store snapshots.`);
    lines.push('');
    lines.push('_Source: .ta/mcp-progress.jsonl (written by the record/replay progress hooks)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'mcp-progress-notifications',
  name: 'Progress Notifications',
  category: 'mcp',
  description: 'Turns record/replay pipeline events into MCP progress notifications: token-keyed notifications/progress frames throttled to one per 250ms, cancellation of missing replay units, a .ta/mcp-progress.jsonl ledger, and a report section rendering it.',
  keywords: ['mcp', 'progress', 'notifications', 'throttle', 'cancel', 'ledger'],
  features: [
    { id: 'mcp-progress-notifications:progress-tokens', name: 'Progress tokens', description: 'The ProgressSink keys work by progressToken (record:<unit>, replay:<unit>) and each emitted frame is protocol-shaped: {jsonrpc:\'2.0\', method:\'notifications/progress\', params:{progressToken, progress, total?}}.', kind: 'hook' },
    { id: 'mcp-progress-notifications:throttled-emit', name: 'Throttled emit', description: 'Ticks become frames only when ≥250ms passed since the last emit or the token completed its total, so bursts of cases cannot flood the notification channel.', kind: 'hook' },
    { id: 'mcp-progress-notifications:cancel-tracking', name: 'Cancel tracking', description: 'cancel(token) marks a token cancelled; a replay case with status \'missing\' cancels that unit\'s token, and every later tick is dropped and counted in sink.dropped.', kind: 'hook' },
    { id: 'mcp-progress-notifications:case-hooks', name: 'Case hooks', description: 'record:case and replay:case handlers tick the sink per case and journal every emitted frame to .ta/mcp-progress.jsonl (best-effort; never breaks the pipeline).', kind: 'hook' },
    { id: 'mcp-progress-notifications:progress-report', name: 'Progress report', description: 'A report section renders the ledger: per-token last progress, totals, emitted frame counts, and the throttle policy note.', kind: 'report' },
  ],
  register(ctx) {
    const sink = new ProgressSink();
    ctx.store.set('mcp-progress-notifications:sink', sink);
    const file = path.join(ctx.config.artifactsDir, 'mcp-progress.jsonl');
    const persist = async (frame: Record<string, unknown> | null): Promise<void> => {
      if (frame === null) return;
      try {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.appendFile(file, JSON.stringify(frame) + '\n', 'utf8');
      } catch { /* journaling is best-effort */ }
    };
    ctx.on('record:case', async (payload) => {
      try {
        const p = isObj(payload) ? payload : {};
        const unit = typeof p['unit'] === 'string' ? p['unit'] : 'unknown';
        await persist(sink.tick(`record:${unit}`, ctx.config.record.cases));
      } catch { /* progress bookkeeping must never throw */ }
    });
    ctx.on('replay:case', async (payload) => {
      try {
        const p = isObj(payload) ? payload : {};
        const unit = typeof p['unit'] === 'string' ? p['unit'] : 'unknown';
        const token = `replay:${unit}`;
        if (p['status'] === 'missing') sink.cancel(token);
        await persist(sink.tick(token));
      } catch { /* progress bookkeeping must never throw */ }
    });
    ctx.registerReporter(progressSection);
  },
};

export default m;
