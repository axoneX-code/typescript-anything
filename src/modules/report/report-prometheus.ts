import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * report-prometheus — renders the pipeline run in the Prometheus text
 * exposition format: counters (cases, diff statuses, gate checks), gauges
 * (modules, features, gate duration, bench speedup), one histogram built
 * from the bench sample times, HELP/TYPE lines for every family, and
 * escaped label values. The text is written to .ta/prometheus.txt and
 * fenced into the report.
 */

interface Side { passMs?: number[]; perOpMs?: number; name?: string }

const BUCKETS: readonly number[] = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];

function escLabelValue(v: string): string {
  return v.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('"', '\\"');
}

function escHelp(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n');
}

function family(name: string, help: string, type: 'counter' | 'gauge' | 'histogram', samples: readonly string[]): string[] {
  return [`# HELP ${name} ${escHelp(help)}`, `# TYPE ${name} ${type}`, ...samples];
}

function renderExposition(rctx: ReportContext): string {
  const a = rctx.artifacts;
  const lines: string[] = [];
  const caseSamples: string[] = [];
  if (a.cases) caseSamples.push(`ta_cases_total{phase="record"} ${a.cases.length}`);
  if (a.replay) caseSamples.push(`ta_cases_total{phase="replay"} ${a.replay.length}`);
  if (caseSamples.length > 0) lines.push(...family('ta_cases_total', 'Recorded pipeline cases by phase.', 'counter', caseSamples));

  if (a.diff) {
    const samples = [`ta_diff_cases_total{status="equal"} ${a.diff.equal}`, `ta_diff_cases_total{status="divergent"} ${a.diff.divergent}`, `ta_diff_cases_total{status="error"} ${a.diff.errors}`];
    lines.push(...family('ta_diff_cases_total', 'Replay diff cases by verdict.', 'counter', samples));
  }

  if (a.gate) {
    const samples: string[] = [];
    for (const status of ['pass', 'fail', 'warn', 'skip'] as const) {
      const n = a.gate.checks.filter((c) => c.status === status).length;
      if (n > 0) samples.push(`ta_gate_checks_total{status="${status}",severity="mixed"} ${n}`);
    }
    if (samples.length > 0) lines.push(...family('ta_gate_checks_total', 'Gate checks by status.', 'counter', samples));
    lines.push(...family('ta_gate_duration_ms', 'Wall-clock duration of the last gate run.', 'gauge', [`ta_gate_duration_ms ${a.gate.durationMs}`]));
  }

  const gaugeSamples = [`ta_modules ${rctx.stats.modules}`, `ta_features ${rctx.stats.features}`];
  const files = (a.analysis as { files?: { total?: number; typescript?: number; javascript?: number } } | undefined)?.files;
  if (files) gaugeSamples.push(`ta_files_total ${files.total ?? 0}`, `ta_files_typescript ${files.typescript ?? 0}`, `ta_files_javascript ${files.javascript ?? 0}`);
  const bench = a.bench as { speedup?: number } | undefined;
  if (bench && typeof bench.speedup === 'number') gaugeSamples.push(`ta_bench_speedup ${bench.speedup}`);
  lines.push(...family('ta_modules', 'Registered modules and features.', 'gauge', gaugeSamples));

  const histogram = renderHistogram(a.bench as { original?: Side; ported?: Side } | undefined);
  if (histogram !== null) lines.push(...histogram);
  return lines.join('\n') + '\n';
}

function renderHistogram(bench: { original?: Side; ported?: Side } | undefined): string[] | null {
  const sides: Array<{ impl: string; passMs: number[] }> = [];
  for (const [key, impl] of [['original', 'original'], ['ported', 'ported']] as const) {
    const side = bench?.[key];
    if (side && Array.isArray(side.passMs) && side.passMs.length > 0) sides.push({ impl, passMs: side.passMs });
  }
  if (sides.length === 0) return null;
  const samples: string[] = [];
  for (const { impl, passMs } of sides) {
    const sorted = [...passMs].sort((x, y) => x - y);
    for (const le of BUCKETS) {
      const count = sorted.filter((v) => v <= le).length;
      samples.push(`ta_bench_sample_ms_bucket{impl="${escLabelValue(impl)}",le="${le}"} ${count}`);
    }
    samples.push(`ta_bench_sample_ms_bucket{impl="${escLabelValue(impl)}",le="+Inf"} ${sorted.length}`);
    samples.push(`ta_bench_sample_ms_sum{impl="${escLabelValue(impl)}"} ${sorted.reduce((acc, v) => acc + v, 0).toFixed(3)}`);
    samples.push(`ta_bench_sample_ms_count{impl="${escLabelValue(impl)}"} ${sorted.length}`);
  }
  return family('ta_bench_sample_ms', 'Benchmark sample wall-times (per pass, ms).', 'histogram', samples);
}

const prometheusSection: ReporterSection = {
  id: 'report-prometheus',
  title: 'Prometheus metrics',
  order: 650,
  description: 'Prometheus text exposition of the run: counters, gauges, a bench histogram, HELP/TYPE lines, escaped labels — written to .ta/prometheus.txt.',
  render: async (rctx: ReportContext): Promise<string> => {
    const text = renderExposition(rctx);
    let wrote = false;
    const outPath = path.join(rctx.config.artifactsDir, 'prometheus.txt');
    try {
      await fsp.mkdir(rctx.config.artifactsDir, { recursive: true });
      await fsp.writeFile(outPath, text, 'utf8');
      wrote = true;
    } catch { /* exposition text still renders inline */ }
    const families = (text.match(/^# TYPE/gm) ?? []).length;
    const lines: string[] = ['### Prometheus metrics', ''];
    lines.push(`- ${families} metric families rendered in exposition format (counters, gauges${rctx.artifacts.bench ? ', histogram' : ''})`);
    lines.push(wrote ? `- scrape file: \`${outPath}\` (point a textfile collector at it)` : '- scrape file: not written (artifacts dir unwritable — exposition inline only)');
    lines.push('');
    lines.push('```prometheus');
    lines.push(text.trimEnd());
    lines.push('```');
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'report-prometheus',
  name: 'Prometheus Text',
  category: 'report',
  description: 'Renders the pipeline run as Prometheus text exposition: case/diff/gate counters, module/feature/gate-duration gauges, a bench sample-time histogram, HELP/TYPE lines and escaped label values, written to .ta/prometheus.txt.',
  keywords: ['prometheus', 'metrics', 'exposition', 'histogram', 'report'],
  features: [
    { id: 'report-prometheus:counters', name: 'Counters', description: 'ta_cases_total by phase, ta_diff_cases_total by verdict and ta_gate_checks_total by status — each family only when its artifact exists.', kind: 'report' },
    { id: 'report-prometheus:gauges', name: 'Gauges', description: 'ta_modules/ta_features, gate duration, analysis file counts (total/ts/js) and bench speedup render as gauges.', kind: 'report' },
    { id: 'report-prometheus:histograms', name: 'Histograms', description: 'Bench passMs samples become ta_bench_sample_ms with 10 fixed le-buckets +Inf, sum and count per impl (original/ported).', kind: 'report' },
    { id: 'report-prometheus:help-type', name: 'HELP/TYPE + escaping', description: 'Every family carries # HELP and # TYPE lines; label values escape backslashes, quotes and newlines per the exposition spec, and the text is also written to .ta/prometheus.txt.', kind: 'report' },
  ],
  register(ctx) {
    try { ctx.registerReporter(prometheusSection); } catch (err) { ctx.log.warn(`report-prometheus: registration failed: ${String(err)}`); }
  },
};

export default m;
