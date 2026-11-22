import type { EventName, Module, ReporterSection } from '../../types.js';

/**
 * observ-metrics — an in-memory metrics registry fed by pipeline bus events:
 * counters for recorded cases, gate checks, analyzed files and fs changes;
 * gauges for the live registry size; fixed-bound histograms for phase
 * durations with p50/p90/p99 computed from the cumulative bucket counts.
 * The report section renders every metric as a markdown table.
 */

type HistMetric = { kind: 'histogram'; bounds: number[]; counts: number[]; sum: number; count: number; min: number; max: number };
type Metric = { kind: 'counter' | 'gauge'; value: number } | HistMetric;

const BOUNDS: readonly number[] = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, Infinity];
const UNIT_CAP = 32;

/** Fixed-bucket index for a non-negative observation (last bucket is +Inf). */
function bucketOf(v: number): number {
  for (let i = 0; i < BOUNDS.length; i++) if (v <= BOUNDS[i]) return i;
  return BOUNDS.length - 1;
}

/** Approximate quantile: first bucket whose cumulative count reaches q*count. */
function quantile(h: HistMetric, q: number): number {
  const target = q * h.count;
  let seen = 0;
  for (let i = 0; i < h.counts.length; i++) {
    seen += h.counts[i];
    if (seen >= target) return h.bounds[i];
  }
  return h.max;
}

function inc(reg: Map<string, Metric>, name: string, by = 1): void {
  const cur = reg.get(name);
  if (cur && cur.kind === 'counter') { cur.value += by; return; }
  reg.set(name, { kind: 'counter', value: by });
}

function setGauge(reg: Map<string, Metric>, name: string, value: number): void {
  reg.set(name, { kind: 'gauge', value });
}

function observe(reg: Map<string, Metric>, name: string, v: number): void {
  const cur = reg.get(name);
  if (cur && cur.kind === 'histogram') {
    cur.counts[bucketOf(v)] += 1;
    cur.count += 1;
    cur.sum += v;
    cur.min = Math.min(cur.min, v);
    cur.max = Math.max(cur.max, v);
    return;
  }
  const h: HistMetric = { kind: 'histogram', bounds: [...BOUNDS], counts: new Array<number>(BOUNDS.length).fill(0), sum: v, count: 1, min: v, max: v };
  h.counts[bucketOf(v)] = 1;
  reg.set(name, h);
}

/** Extract a non-negative duration-ish number from an event payload, else null. */
function numField(payload: unknown, keys: readonly string[]): number | null {
  if (payload === null || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const k of keys) {
    const v = p[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return v;
  }
  return null;
}

function caseLike(payload: unknown): Record<string, unknown> | null {
  if (payload === null || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['case', 'row']) {
    const inner = p[key];
    if (inner !== null && typeof inner === 'object') return inner as Record<string, unknown>;
  }
  return p;
}

const PHASE_ENDS: readonly (readonly [EventName, string])[] = [
  ['record:after', 'record'], ['replay:after', 'replay'], ['diff:after', 'diff'],
  ['gate:after', 'gate'], ['bench:after', 'bench'], ['fuzz:after', 'fuzz'],
  ['port:after', 'port'], ['report:after', 'report'],
];

const m: Module = {
  id: 'observ-metrics',
  name: 'Metrics',
  category: 'observ',
  description: 'Counts cases, gate checks and analyzed files into counters, tracks registry size as gauges, and buckets phase durations into fixed-bound histograms whose p50/p90/p99 land in the report.',
  keywords: ['metrics', 'counters', 'gauges', 'histograms', 'percentiles', 'observability'],
  features: [
    { id: 'observ-metrics:counter-inc', name: 'Counter inc', description: 'ta_cases_total, ta_gate_checks_total (plus one counter per check status), ta_files_analyzed_total and ta_fs_changes_total increment on the matching bus events; per-unit case series are capped at 32 units.', kind: 'hook' },
    { id: 'observ-metrics:gauge-set', name: 'Gauge set', description: 'ta_modules and ta_features gauges are (re)set from the live report stats at render time, showing registry size alongside the event-fed counters.', kind: 'hook' },
    { id: 'observ-metrics:fixed-buckets', name: 'Fixed buckets', description: 'Histogram observations land in fixed upper bounds [1,2,5,10,25,50,100,250,500,1000,+Inf] per phase (ta_phase_<phase>_ms from durationMs/duration/elapsedMs payloads).', kind: 'utility' },
    { id: 'observ-metrics:percentiles', name: 'Percentiles', description: 'p50/p90/p99 are computed by walking the cumulative bucket counts to the first bucket covering the quantile target — a documented bucket-bound approximation, plus exact min/max/sum.', kind: 'utility' },
    { id: 'observ-metrics:registry-table', name: 'Registry table', description: 'Report section listing every metric with kind and value; histograms render as n=, p50=, p90=, p99=, max= in one cell.', kind: 'report' },
  ],
  register(ctx) {
    const reg = new Map<string, Metric>();
    const perUnit = new Map<string, number>();

    ctx.on('record:case', (payload: unknown) => {
      inc(reg, 'ta_cases_total');
      const row = caseLike(payload);
      if (row && row['error'] !== undefined) inc(reg, 'ta_case_errors_total');
      const unit = row && typeof row['unit'] === 'string' && row['unit'] ? row['unit'] : null;
      if (unit && (perUnit.has(unit) || perUnit.size < UNIT_CAP)) {
        perUnit.set(unit, (perUnit.get(unit) ?? 0) + 1);
      }
    });
    ctx.on('gate:check', (payload: unknown) => {
      inc(reg, 'ta_gate_checks_total');
      const status = payload !== null && typeof payload === 'object'
        ? (payload as Record<string, unknown>)['status'] : undefined;
      const slug = typeof status === 'string' ? status.replace(/[^a-z0-9_]+/gi, '_') : 'unknown';
      inc(reg, `ta_gate_checks_${slug}_total`);
    });
    ctx.on('analyze:file', () => inc(reg, 'ta_files_analyzed_total'));
    ctx.on('watch:change', () => inc(reg, 'ta_fs_changes_total'));

    for (const [event, phase] of PHASE_ENDS) {
      ctx.on(event, (payload: unknown) => {
        const ms = numField(payload, ['durationMs', 'duration', 'elapsedMs']);
        if (ms !== null) observe(reg, `ta_phase_${phase}_ms`, ms);
      });
    }

    const section: ReporterSection = {
      id: 'observ-metrics',
      title: 'Metrics registry',
      order: 820,
      description: 'Live counters, gauges and fixed-bucket histograms fed by pipeline events.',
      render: (rctx) => {
        setGauge(reg, 'ta_modules', rctx.stats.modules);
        setGauge(reg, 'ta_features', rctx.stats.features);
        const rows = [...reg.entries()].sort((a, b) => a[0].localeCompare(b[0]));
        if (rows.length === 0) {
          return '_No metrics observed yet — counters appear as soon as pipeline events fire._';
        }
        const out = ['### Metrics registry', '', '| metric | kind | value |', '| --- | --- | --- |'];
        for (const [name, metric] of rows) {
          if (metric.kind === 'histogram') {
            out.push(`| ${name} | histogram | n=${metric.count} p50=${quantile(metric, 0.5)} p90=${quantile(metric, 0.9)} p99=${quantile(metric, 0.99)} max=${metric.max} |`);
          } else {
            out.push(`| ${name} | ${metric.kind} | ${metric.value} |`);
          }
        }
        const topUnits = [...perUnit.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
          .map(([u, n]) => `${u} (${n})`).join(', ');
        out.push('');
        out.push(`- units recorded: ${perUnit.size}${topUnits ? ` — top: ${topUnits}` : ''}`);
        out.push('- percentiles are bucket-bound approximations; min/max/sum are exact.');
        out.push('');
        return out.join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
