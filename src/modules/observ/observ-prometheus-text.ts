import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-prometheus-text — renders the text exposition format (0.0.4) for
 * the run: every family ships a # HELP line, a # TYPE line, and samples with
 * escaped label values. Metric names are sanitized to the Prometheus grammar
 * (dots and case fold away), and histogram artifacts from .ta/histograms.json
 * render as _bucket{le=...}/_sum/_count families. The exposition is written
 * to .ta/prometheus.txt and embedded in the report.
 */

function metricName(raw: string): string {
  const name = raw.toLowerCase().replace(/[^a-z0-9_:]/g, '_');
  return /^[a-z_:]/.test(name) ? name : `ta_${name}`;
}

function escLabel(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

function family(name: string, help: string, type: 'counter' | 'gauge' | 'histogram', samples: string[]): string[] {
  return [`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`, ...samples];
}

interface HistSnap {
  bounds?: number[];
  counts?: number[];
  sum?: number;
  count?: number;
}

const m: Module = {
  id: 'observ-prometheus-text',
  name: 'Prometheus Text',
  category: 'observ',
  description: 'Renders the run as a Prometheus text exposition — gauges for registry size, counters for gate/diff/case statuses, and histogram bucket families from .ta/histograms.json — written to .ta/prometheus.txt and embedded in the report.',
  keywords: ['prometheus', 'exposition', 'metrics', 'text-format', 'observability'],
  features: [
    { id: 'observ-prometheus-text:exposition-render', name: 'Exposition render', description: 'Emits the text exposition format: # HELP and # TYPE lines precede every family, samples are name{labels} value, and the full text is written to .ta/prometheus.txt and fenced into the report.', kind: 'report' },
    { id: 'observ-prometheus-text:name-sanitize', name: 'Name sanitize', description: 'Metric names fold to lowercase with [^a-zA-Z0-9_:] replaced by _ and a ta_ prefix when the first character is a digit, so phase.record.ms becomes phase_record_ms.', kind: 'utility' },
    { id: 'observ-prometheus-text:label-escape', name: 'Label escape', description: 'Label values escape backslash, newline and double quote exactly as the text format requires; status labels carry values like "pass"/"divergent".', kind: 'utility' },
    { id: 'observ-prometheus-text:type-families', name: 'Type families', description: 'Registry sizes render as gauges, gate checks / diff cases / recorded cases as counters with status labels, and persisted histograms as _bucket{le="bound"} series plus _sum and _count with TYPE histogram.', kind: 'report' },
  ],
  register(ctx) {
    const outFile = path.join(ctx.config.artifactsDir, 'prometheus.txt');
    const section: ReporterSection = {
      id: 'observ-prometheus-text',
      title: 'Prometheus exposition',
      order: 890,
      description: 'Text exposition format render (.ta/prometheus.txt).',
      render: async (rctx) => {
        try {
          const lines: string[] = [];
          lines.push(...family(metricName('ta_modules'), 'Modules in the live registry.', 'gauge', [`ta_modules ${rctx.stats.modules}`]));
          lines.push(...family(metricName('ta_features'), 'Machine-counted features.', 'gauge', [`ta_features ${rctx.stats.features}`]));

          const gate = rctx.artifacts.gate;
          if (gate && Array.isArray(gate.checks)) {
            const byStatus = new Map<string, number>();
            for (const c of gate.checks) byStatus.set(c.status, (byStatus.get(c.status) ?? 0) + 1);
            lines.push(...family('ta_gate_checks', 'Gate checks by status.', 'counter',
              [...byStatus.entries()].map(([st, n]) => `ta_gate_checks{status="${escLabel(st)}"} ${n}`)));
            const secs = typeof gate.durationMs === 'number' ? (gate.durationMs / 1000).toFixed(3) : '0.000';
            lines.push(...family('ta_gate_duration_seconds', 'Gate wall-clock duration.', 'gauge', [`ta_gate_duration_seconds ${secs}`]));
          }
          const diff = rctx.artifacts.diff;
          if (diff && Array.isArray(diff.cases)) {
            const byStatus = new Map<string, number>();
            for (const c of diff.cases) byStatus.set(c.status, (byStatus.get(c.status) ?? 0) + 1);
            lines.push(...family('ta_diff_cases', 'Diff cases by status.', 'counter',
              [...byStatus.entries()].map(([st, n]) => `ta_diff_cases{status="${escLabel(st)}"} ${n}`)));
          }
          const cases = rctx.artifacts.cases;
          if (Array.isArray(cases)) {
            const errors = cases.filter((c) => c.error !== undefined).length;
            lines.push(...family('ta_cases_recorded', 'Recorded cases.', 'counter', [`ta_cases_recorded ${cases.length}`]));
            lines.push(...family('ta_case_errors', 'Recorded cases that threw.', 'counter', [`ta_case_errors ${errors}`]));
          }

          let histCount = 0;
          try {
            const parsed = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'histograms.json'), 'utf8')) as Record<string, unknown>;
            const hists = parsed['histograms'];
            if (hists !== null && typeof hists === 'object' && !Array.isArray(hists)) {
              for (const [rawName, snapRaw] of Object.entries(hists as Record<string, unknown>)) {
                const snap = snapRaw as HistSnap;
                if (!Array.isArray(snap.bounds) || !Array.isArray(snap.counts)) continue;
                const name = metricName(rawName);
                histCount++;
                const samples: string[] = [];
                let cumulative = 0;
                for (let i = 0; i < snap.bounds.length; i++) {
                  cumulative += snap.counts[i] ?? 0;
                  const le = snap.bounds[i] === Infinity ? '+Inf' : String(snap.bounds[i]);
                  samples.push(`${name}_bucket{le="${le}"} ${cumulative}`);
                }
                samples.push(`${name}_sum ${snap.sum ?? 0}`);
                samples.push(`${name}_count ${snap.count ?? 0}`);
                lines.push(...family(name, `Fixed-bucket histogram for ${rawName}.`, 'histogram', samples));
              }
            }
          } catch { /* no histogram artifact — counter/gauge families only */ }

          const text = lines.join('\n') + '\n';
          await fsp.mkdir(path.dirname(outFile), { recursive: true });
          const tmp = `${outFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.writeFile(tmp, text, 'utf8');
          await fsp.rename(tmp, outFile);

          const shown = lines.slice(0, 40);
          const elided = lines.length > 40 ? `\n… ${lines.length - 40} more lines — full exposition at .ta/prometheus.txt` : '';
          return [
            '### Prometheus exposition',
            '',
            `**.ta/prometheus.txt** — ${lines.length} lines${histCount ? `, ${histCount} histogram families` : ''}.`,
            '',
            '```prometheus',
            shown.join('\n'),
            '```',
            elided.trim(),
            '',
          ].filter((l) => l !== '').join('\n');
        } catch (err) {
          return `_Prometheus render failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
