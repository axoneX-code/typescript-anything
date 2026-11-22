import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-opentelemetry-shim — assembles an OTLP/JSON-shaped export document
 * from local artifacts and writes it to .ta/otlp-export.json. The resource
 * block carries service.* and telemetry.sdk.* attributes read from
 * package.json; spans are consumed verbatim from .ta/spans.jsonl (the tracer
 * already emits OTLP field names) into one resourceSpans scope; metrics
 * (registry sizes, gate check counts, diff statuses) become gauge/sum
 * families with attribute-carrying data points. A compatibility profile
 * documents the exact JSON mapping used.
 */

interface DataPoint {
  attributes: Array<{ key: string; value: unknown }>;
  timeUnixNano: string;
  asInt: number;
}

function nowNano(): string {
  return String(Date.now() * 1e6);
}

async function readService(root: string): Promise<{ name: string; version: string }> {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    return {
      name: typeof pkg['name'] === 'string' && pkg['name'] ? pkg['name'] : 'unknown-service',
      version: typeof pkg['version'] === 'string' && pkg['version'] ? pkg['version'] : '0.0.0',
    };
  } catch {
    return { name: 'unknown-service', version: '0.0.0' };
  }
}

function gauge(name: string, description: string, points: DataPoint[]): Record<string, unknown> {
  return { name, description, unit: '1', gauge: { dataPoints: points } };
}

function monotonicSum(name: string, description: string, points: DataPoint[]): Record<string, unknown> {
  // aggregationTemporality 2 = CUMULATIVE in the OTLP protobuf enum
  return { name, description, unit: '1', sum: { dataPoints: points, aggregationTemporality: 2, isMonotonic: true } };
}

function point(extra: Array<{ key: string; value: unknown }>, asInt: number): DataPoint {
  return { attributes: extra, timeUnixNano: nowNano(), asInt };
}

const m: Module = {
  id: 'observ-opentelemetry-shim',
  name: 'OTLP Shim',
  category: 'observ',
  description: 'Builds an OTLP-shaped JSON export document from local evidence — resource attributes from package.json, spans from .ta/spans.jsonl, gauge/sum metric families from gate/diff/registry data — and writes it to .ta/otlp-export.json.',
  keywords: ['otlp', 'opentelemetry', 'export', 'spans', 'metrics', 'observability'],
  features: [
    { id: 'observ-opentelemetry-shim:spans-json', name: 'Spans JSON', description: 'Every parseable span line from .ta/spans.jsonl is placed verbatim into one resourceSpans > scopeSpans > spans array (the tracer already emits traceId/spanId/parentSpanId/unix-nano fields); malformed lines are counted and skipped.', kind: 'report' },
    { id: 'observ-opentelemetry-shim:metrics-json', name: 'Metrics JSON', description: 'Emits OTLP gauge families (ta.modules, ta.features) and monotonic cumulative sum families (ta.gate_checks and ta.diff_cases with status attributes) with timeUnixNano data points.', kind: 'report' },
    { id: 'observ-opentelemetry-shim:resource-attrs', name: 'Resource attributes', description: 'The resource block carries service.name/service.version from package.json plus telemetry.sdk.name/language/version attributes, with documented fallbacks for unreadable manifests.', kind: 'utility' },
    { id: 'observ-opentelemetry-shim:compat-profile', name: 'Compatibility profile', description: 'The document embeds a compatibility block (otlpVersion 1.0.0-json, camelCase field style, droppedSpans count) so receivers can detect the shim shape; the whole export lands atomically at .ta/otlp-export.json.', kind: 'utility' },
  ],
  register(ctx) {
    const outFile = path.join(ctx.config.artifactsDir, 'otlp-export.json');
    const section: ReporterSection = {
      id: 'observ-opentelemetry-shim',
      title: 'OTLP export',
      order: 880,
      description: 'OTLP/JSON-shaped export document assembled from artifacts (.ta/otlp-export.json).',
      render: async (rctx) => {
        try {
          const service = await readService(rctx.projectRoot);
          const resource = {
            attributes: [
              { key: 'service.name', value: service.name },
              { key: 'service.version', value: service.version },
              { key: 'telemetry.sdk.name', value: 'typescript-anything' },
              { key: 'telemetry.sdk.language', value: 'node' },
            ],
          };
          const scope = { scope: { name: 'ta.observ', version: '1.0.0' } };

          const spansFile = path.join(rctx.config.artifactsDir, 'spans.jsonl');
          const spans: unknown[] = [];
          let droppedSpans = 0;
          try {
            const text = await fsp.readFile(spansFile, 'utf8');
            for (const line of text.split('\n')) {
              const t = line.trim();
              if (!t) continue;
              try { spans.push(JSON.parse(t)); } catch { droppedSpans++; }
            }
          } catch { /* no spans artifact — empty export is valid OTLP */ }

          const gate = rctx.artifacts.gate;
          const gateByStatus = new Map<string, number>();
          if (gate && Array.isArray(gate.checks)) {
            for (const c of gate.checks) gateByStatus.set(c.status, (gateByStatus.get(c.status) ?? 0) + 1);
          }
          const diff = rctx.artifacts.diff;
          const diffByStatus = new Map<string, number>();
          if (diff && Array.isArray(diff.cases)) {
            for (const c of diff.cases) diffByStatus.set(c.status, (diffByStatus.get(c.status) ?? 0) + 1);
          }
          const families: Record<string, unknown>[] = [
            gauge('ta.modules', 'Modules in the live registry.', [point([], rctx.stats.modules)]),
            gauge('ta.features', 'Machine-counted features in the live registry.', [point([], rctx.stats.features)]),
            monotonicSum('ta.gate_checks', 'Gate checks by status.', [...gateByStatus.entries()]
              .map(([status, n]) => point([{ key: 'status', value: status }], n))),
            monotonicSum('ta.diff_cases', 'Diff cases by status.', [...diffByStatus.entries()]
              .map(([status, n]) => point([{ key: 'status', value: status }], n))),
          ];

          const doc = {
            compatibility: {
              otlpVersion: '1.0.0-json',
              fieldStyle: 'camelCase (OTLP/v1 protobuf JSON mapping)',
              spansSource: '.ta/spans.jsonl consumed verbatim',
              droppedSpans,
            },
            resource,
            resourceSpans: [{ resource, scopeSpans: [{ ...scope, spans }] }],
            resourceMetrics: [{ resource, scopeMetrics: [{ ...scope, metrics: families }] }],
          };
          await fsp.mkdir(path.dirname(outFile), { recursive: true });
          const tmp = `${outFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
          await fsp.rename(tmp, outFile);

          return [
            '### OTLP export',
            '',
            `**.ta/otlp-export.json** — OTLP/JSON 1.0.0-shaped document written atomically.`,
            '',
            `- resource: \`${service.name}@${service.version}\` with 4 attributes (service.*, telemetry.sdk.*)`,
            `- resourceSpans: **${spans.length} spans** in scope \`ta.observ\`${droppedSpans ? ` (${droppedSpans} malformed lines skipped)` : ''}`,
            `- resourceMetrics: **${families.length} families** — 2 gauges + 2 cumulative sums${gateByStatus.size || diffByStatus.size ? ` (gate: ${[...gateByStatus.values()].reduce((a, b) => a + b, 0)} checks, diff: ${[...diffByStatus.values()].reduce((a, b) => a + b, 0)} cases)` : ''}`,
            `- compatibility: camelCase JSON mapping, spans verbatim from the tracer artifact`,
            '',
          ].join('\n');
        } catch (err) {
          return `_OTLP export failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
