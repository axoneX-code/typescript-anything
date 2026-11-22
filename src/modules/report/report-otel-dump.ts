import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Case, Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * report-otel-dump — renders the pipeline run as an OTLP-JSON-lite dump:
 * one resource (service name/version read from package.json), a span for
 * every phase with timing evidence (record/replay case timestamps, gate
 * startedAt+durationMs), and metric points (case counters, diff status
 * counters, module/feature gauges). The dump is written to
 * .ta/otel-dump.json and summarized in the report.
 */

interface Span { name: string; startUnixMs: number; durationMs: number; attributes: Record<string, number> }
interface MetricPoint { name: string; kind: 'counter' | 'gauge'; value: number; labels: Record<string, string> }

function caseSpan(name: string, cases: Case[] | undefined): Span | null {
  if (!cases || cases.length === 0) return null;
  const times = cases.map((c) => c.ts).filter((t) => typeof t === 'number' && Number.isFinite(t));
  if (times.length === 0) return null;
  const start = Math.min(...times);
  const end = Math.max(...times);
  return { name, startUnixMs: start, durationMs: Math.max(0, end - start), attributes: { 'ta.cases': cases.length } };
}

function spansFor(artifacts: ReportContext['artifacts']): Span[] {
  const spans: Span[] = [];
  const record = caseSpan('ta.record', artifacts.cases);
  if (record) spans.push(record);
  const replay = caseSpan('ta.replay', artifacts.replay);
  if (replay) spans.push(replay);
  if (artifacts.gate) {
    const start = Date.parse(artifacts.gate.startedAt);
    if (Number.isFinite(start)) {
      spans.push({ name: 'ta.gate', startUnixMs: start, durationMs: Math.max(0, artifacts.gate.durationMs), attributes: { 'ta.checks': artifacts.gate.checks.length, 'ta.passed': artifacts.gate.passed ? 1 : 0 } });
    }
  }
  return spans;
}

function metricsFor(artifacts: ReportContext['artifacts'], stats: { modules: number; features: number }): MetricPoint[] {
  const out: MetricPoint[] = [];
  if (artifacts.cases) out.push({ name: 'ta_cases', kind: 'counter', value: artifacts.cases.length, labels: { phase: 'record' } });
  if (artifacts.replay) out.push({ name: 'ta_cases', kind: 'counter', value: artifacts.replay.length, labels: { phase: 'replay' } });
  if (artifacts.diff) {
    const d = artifacts.diff;
    out.push({ name: 'ta_diff_cases', kind: 'counter', value: d.equal, labels: { status: 'equal' } });
    out.push({ name: 'ta_diff_cases', kind: 'counter', value: d.divergent, labels: { status: 'divergent' } });
    out.push({ name: 'ta_diff_cases', kind: 'counter', value: d.errors, labels: { status: 'error' } });
  }
  if (artifacts.gate) {
    for (const status of ['pass', 'fail', 'warn', 'skip'] as const) {
      const n = artifacts.gate.checks.filter((c) => c.status === status).length;
      if (n > 0) out.push({ name: 'ta_gate_checks', kind: 'counter', value: n, labels: { status } });
    }
    out.push({ name: 'ta_gate_duration_ms', kind: 'gauge', value: artifacts.gate.durationMs, labels: {} });
  }
  out.push({ name: 'ta_modules', kind: 'gauge', value: stats.modules, labels: {} });
  out.push({ name: 'ta_features', kind: 'gauge', value: stats.features, labels: {} });
  return out;
}

async function resourceFor(projectRoot: string): Promise<Record<string, string>> {
  let name = 'typescript-anything';
  let version = '0.0.0';
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(projectRoot, 'package.json'), 'utf8')) as { name?: string; version?: string };
    if (typeof pkg.name === 'string' && pkg.name) name = pkg.name;
    if (typeof pkg.version === 'string' && pkg.version) version = pkg.version;
  } catch { /* defaults stand when package.json is unreadable */ }
  return {
    'service.name': name,
    'service.version': version,
    'telemetry.sdk.name': 'typescript-anything-report',
    'telemetry.sdk.language': 'typescript',
  };
}

const otelSection: ReporterSection = {
  id: 'report-otel-dump',
  title: 'OTel dump',
  order: 640,
  description: 'OTLP-JSON-lite artifact dump: phase spans with real timing, metric points, and the resource attributes — written to .ta/otel-dump.json.',
  render: async (rctx: ReportContext): Promise<string> => {
    const spans = spansFor(rctx.artifacts);
    const metrics = metricsFor(rctx.artifacts, rctx.stats);
    const resource = await resourceFor(rctx.projectRoot);
    const dump = {
      resource,
      resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'typescript-anything' }, spans: spans.map((s) => ({ name: s.name, startTimeUnixMs: s.startUnixMs, durationMs: s.durationMs, attributes: s.attributes })) }] }],
      resourceMetrics: [{ resource, scopeMetrics: [{ scope: { name: 'typescript-anything' }, metrics: metrics.map((mp) => ({ name: mp.name, kind: mp.kind, value: mp.value, labels: mp.labels })) }] }],
    };
    let wrote = false;
    let outPath = path.join(rctx.config.artifactsDir, 'otel-dump.json');
    try {
      await fsp.mkdir(rctx.config.artifactsDir, { recursive: true });
      await fsp.writeFile(outPath, JSON.stringify(dump, null, 2) + '\n', 'utf8');
      wrote = true;
    } catch { /* dumping is best-effort; the markdown section still renders */ }
    const lines: string[] = ['### OTel dump', ''];
    lines.push(`- resource: \`${resource['service.name']}@${resource['service.version']}\` (sdk ${resource['telemetry.sdk.name']})`);
    lines.push(`- spans: ${spans.length} (${spans.map((s) => s.name).join(', ') || 'none — run the pipeline first'})`);
    lines.push(`- metric points: ${metrics.length} (counters + gauges)`);
    lines.push(wrote ? `- dump file: \`${outPath}\` (OTLP-JSON-lite, ingestible with a translator)` : '- dump file: not written (artifacts dir unwritable — section still rendered)');
    lines.push('');
    const preview = JSON.stringify({ resource, spans: spans.map((s) => ({ name: s.name, startTimeUnixMs: s.startUnixMs, durationMs: s.durationMs })), metrics: metrics.slice(0, 8) });
    lines.push('```json');
    lines.push(preview.length > 900 ? `${preview.slice(0, 900)}…` : preview);
    lines.push('```');
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'report-otel-dump',
  name: 'OTel Dump',
  category: 'report',
  description: 'Dumps the pipeline run as an OTLP-JSON-lite artifact: phase spans from real case timestamps and gate timing, case/diff/gate metric points, and a service resource — written to .ta/otel-dump.json and previewed in the report.',
  keywords: ['otel', 'opentelemetry', 'otlp', 'spans', 'metrics', 'report'],
  features: [
    { id: 'report-otel-dump:spans', name: 'Spans', description: 'One span per phase with real timing: ta.record/ta.replay from min/max case timestamps, ta.gate from startedAt + durationMs, each carrying case/check attributes.', kind: 'report' },
    { id: 'report-otel-dump:metrics', name: 'Metrics', description: 'Metric points for case counters by phase, diff status counters, gate check counters by status, gate duration gauge and module/feature gauges.', kind: 'report' },
    { id: 'report-otel-dump:resource', name: 'Resource', description: 'The OTLP resource carries service.name/service.version read from package.json (with documented defaults) plus telemetry.sdk attributes identifying this pipeline as the SDK.', kind: 'report' },
    { id: 'report-otel-dump:files', name: 'Dump file', description: 'The full dump is written to .ta/otel-dump.json (best-effort — unwritable artifacts dirs still render the markdown section with a truncating JSON preview).', kind: 'report' },
  ],
  register(ctx) {
    try { ctx.registerReporter(otelSection); } catch (err) { ctx.log.warn(`report-otel-dump: registration failed: ${String(err)}`); }
  },
};

export default m;
