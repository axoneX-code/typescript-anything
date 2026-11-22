import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * observ-tracer — span-tree timing for pipeline phases: `phase:before` opens
 * a span (hex traceId/spanId, parentSpanId from the open stack), `:after`
 * closes it with a measured duration and OTLP-shaped JSON appended to
 * .ta/spans.jsonl. Point events become zero-duration leaf spans; the report
 * shows durations, nesting depth and the slowest span.
 */

interface Span {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  startMs: number;
  startUnixNano: string;
  endUnixNano: string;
  durationMs: number;
  status: string;
  attrs: Record<string, unknown>;
}

const ATTR_KEYS: readonly string[] = ['passed', 'durationMs', 'total', 'divergent', 'equal', 'errors', 'cases', 'checks', 'file'];

function hex(len: number): string {
  return randomUUID().replace(/-/g, '').slice(0, len);
}

function nowNano(): string {
  return String(Math.round((performance.timeOrigin + performance.now()) * 1e6));
}

function statusOf(payload: unknown): string {
  if (payload !== null && typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    if (p['passed'] === false || p['error']) return 'ERROR';
  }
  return 'OK';
}

function attrsOf(payload: unknown, extra?: Record<string, unknown>): Record<string, unknown> {
  const attrs: Record<string, unknown> = { ...extra };
  if (payload !== null && typeof payload === 'object') {
    const p = payload as Record<string, unknown>;
    for (const k of ATTR_KEYS) {
      const v = p[k];
      if (typeof v === 'number' || typeof v === 'boolean') attrs[k] = v;
    }
  }
  return attrs;
}

const PHASES: readonly (readonly [EventName, EventName, string])[] = [
  ['analyze:start', 'analyze:end', 'analyze'],
  ['record:before', 'record:after', 'record'], ['replay:before', 'replay:after', 'replay'],
  ['diff:before', 'diff:after', 'diff'], ['gate:before', 'gate:after', 'gate'],
  ['bench:before', 'bench:after', 'bench'], ['fuzz:before', 'fuzz:after', 'fuzz'],
  ['port:before', 'port:after', 'port'], ['report:before', 'report:after', 'report'],
];

const m: Module = {
  id: 'observ-tracer',
  name: 'Tracer',
  category: 'observ',
  description: 'Times every pipeline phase as a span in a parent/child stack and exports OTLP-shaped span JSON to .ta/spans.jsonl; the report shows durations, nesting depth and the slowest span.',
  keywords: ['tracing', 'spans', 'otel', 'timing', 'observability'],
  features: [
    { id: 'observ-tracer:span-stack', name: 'Span stack', description: 'phase:before opens a span measured with performance.now(); the matching phase:after closes it; unbalanced :after events are ignored defensively and orphans above a closed span are closed implicitly with an implicitlyClosed attribute.', kind: 'hook' },
    { id: 'observ-tracer:nested-tree', name: 'Nested tree', description: 'A span opened while another is still open reuses the parent traceId and records its spanId as parentSpanId, so concurrent phases nest; point events become zero-duration leaf spans.', kind: 'hook' },
    { id: 'observ-tracer:otel-span-json', name: 'OTLP span JSON', description: 'Each exported span carries traceId/spanId/parentSpanId/name/kind/startTimeUnixNano/endTimeUnixNano/durationMs plus a status object and attribute map — the OTLP/JSON span field names.', kind: 'utility' },
    { id: 'observ-tracer:span-export', name: 'Span export', description: 'Closed spans are appended one-per-line to .ta/spans.jsonl with a fire-and-forget write that can never reject into the pipeline.', kind: 'hook' },
    { id: 'observ-tracer:span-report', name: 'Span report', description: 'Report section rendering every recorded span with name, tree depth, duration and status, plus distinct trace count and the slowest span highlighted.', kind: 'report' },
  ],
  register(ctx) {
    const spansFile = path.join(ctx.config.artifactsDir, 'spans.jsonl');
    const stack: Span[] = [];
    let dirReady = false;

    function appendSpan(span: Span): void {
      const line = JSON.stringify({
        traceId: span.traceId, spanId: span.spanId, parentSpanId: span.parentSpanId,
        name: span.name, kind: span.kind,
        startTimeUnixNano: span.startUnixNano, endTimeUnixNano: span.endUnixNano,
        durationMs: Number(span.durationMs.toFixed(3)),
        status: { code: span.status }, attributes: span.attrs,
      });
      const prep = dirReady
        ? Promise.resolve()
        : fsp.mkdir(path.dirname(spansFile), { recursive: true }).then(() => { dirReady = true; });
      prep.then(() => fsp.appendFile(spansFile, line + '\n', 'utf8')).catch(() => {
        // tracing must never break the pipeline
      });
    }

    function startSpan(name: string): Span {
      const parent = stack.length > 0 ? stack[stack.length - 1] : null;
      const span: Span = {
        traceId: parent ? parent.traceId : hex(32), spanId: hex(16),
        parentSpanId: parent ? parent.spanId : null, name, kind: 'INTERNAL',
        startMs: performance.now(), startUnixNano: nowNano(),
        endUnixNano: '', durationMs: 0, status: 'OK', attrs: {},
      };
      stack.push(span);
      return span;
    }

    function finish(span: Span, payload: unknown, implicit: boolean): void {
      span.durationMs = Math.max(0, performance.now() - span.startMs);
      span.endUnixNano = nowNano();
      span.status = implicit ? 'OK' : statusOf(payload);
      span.attrs = attrsOf(payload, implicit ? { implicitlyClosed: true } : undefined);
      appendSpan(span);
    }

    function closeFor(name: string, payload: unknown): void {
      const idx = stack.map((s) => s.name).lastIndexOf(name);
      if (idx === -1) return; // unbalanced :after for a phase we never opened
      while (stack.length > idx) {
        const span = stack.pop();
        if (!span) break;
        finish(span, payload, span.name !== name);
      }
    }

    for (const [before, after, phase] of PHASES) {
      const name = `${phase} run`;
      ctx.on(before, () => { startSpan(name); });
      ctx.on(after, (payload: unknown) => { closeFor(name, payload); });
    }
    ctx.on('watch:change', (payload: unknown) => {
      const span = startSpan('watch.change');
      stack.pop();
      finish(span, payload, false);
    });
    ctx.on('ci:summary', (payload: unknown) => {
      const span = startSpan('ci.summary');
      stack.pop();
      finish(span, payload, false);
    });

    const section: ReporterSection = {
      id: 'observ-tracer',
      title: 'Span tracer',
      order: 830,
      description: 'Recorded spans from .ta/spans.jsonl with duration, nesting depth and status.',
      render: async (rctx) => {
        const file = path.join(rctx.config.artifactsDir, 'spans.jsonl');
        let text = '';
        try { text = await fsp.readFile(file, 'utf8'); } catch { /* no spans yet */ }
        type Row = { name?: unknown; durationMs?: unknown; spanId?: unknown; parentSpanId?: unknown; status?: unknown };
        const rows: Row[] = [];
        for (const line of text.split('\n')) {
          const t = line.trim();
          if (!t) continue;
          try { rows.push(JSON.parse(t) as Row); } catch { /* skip malformed */ }
        }
        if (rows.length === 0) {
          return '_No spans recorded yet — run any pipeline command with this module registered to fill .ta/spans.jsonl._';
        }
        const byId = new Map<string, Row>();
        for (const r of rows) if (typeof r.spanId === 'string') byId.set(r.spanId, r);
        const depthOf = (r: Row): number => {
          let depth = 0;
          let cur: Row | undefined = r;
          const seen = new Set<string>();
          while (cur && typeof cur.parentSpanId === 'string' && !seen.has(cur.parentSpanId)) {
            seen.add(cur.parentSpanId);
            cur = byId.get(cur.parentSpanId);
            depth++;
          }
          return depth;
        };
        const traces = new Set(rows.map((r) => (typeof (r as { traceId?: unknown }).traceId === 'string' ? (r as { traceId: string }).traceId : '?')));
        let slowest: Row | null = null;
        const out = ['### Span tracer', '', `**${rows.length} spans** across ${traces.size} traces in .ta/spans.jsonl.`, '', '| span | depth | duration (ms) | status |', '| --- | --- | --- | --- |'];
        for (const r of rows) {
          const dur = typeof r.durationMs === 'number' ? r.durationMs : 0;
          if (!slowest || dur > (typeof slowest.durationMs === 'number' ? slowest.durationMs : 0)) slowest = r;
          out.push(`| ${String(r.name ?? '?')} | ${depthOf(r)} | ${dur.toFixed(1)} | ${String((r.status as { code?: unknown } | undefined)?.code ?? 'OK')} |`);
        }
        out.push('');
        out.push(`- slowest span: **${String(slowest?.name ?? '-')}** at ${String(typeof slowest?.durationMs === 'number' ? slowest.durationMs.toFixed(1) : '0')} ms`);
        out.push('- spans are OTLP-shaped JSON (traceId/spanId/parentSpanId/unix-nano timestamps) one per line.');
        out.push('');
        return out.join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
