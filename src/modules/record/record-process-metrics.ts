import { constants as perfConstants, PerformanceObserver } from 'node:perf_hooks';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * record-process-metrics — samples process CPU and memory alongside every
 * recorded case, counts GC events through the perf_hooks PerformanceObserver,
 * and flushes a window summary (duration, CPU ratio, rss min/max/avg, GC
 * totals) to .ta/process-metrics.json plus a report section.
 */
const MAX_SAMPLES = 5000;
const MAX_EMITTED_SAMPLES = 2000;

interface MetricSample {
  at: string; caseIdx: number; unit: string; cpuUserUs: number; cpuSysUs: number;
  rss: number; heapUsed: number; external: number; wallSincePrevMs: number;
}

interface GcStats { total: number; byKind: Record<string, number>; durationMs: number; available: boolean; note?: string }

function gcKindName(kind: number): string {
  if (kind === perfConstants.NODE_PERFORMANCE_GC_MAJOR) return 'major';
  if (kind === perfConstants.NODE_PERFORMANCE_GC_MINOR) return 'minor';
  if (kind === perfConstants.NODE_PERFORMANCE_GC_INCREMENTAL) return 'incremental';
  if (kind === perfConstants.NODE_PERFORMANCE_GC_WEAKCB) return 'weakcb';
  return `kind-${kind}`;
}

/** Accepts the current bus payload ({ id, unit }) or a richer row payload. */
function caseLike(payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  for (const key of ['case', 'row']) {
    const inner = p[key];
    if (inner && typeof inner === 'object') return inner as Record<string, unknown>;
  }
  return p;
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const m: Module = {
  id: 'record-process-metrics',
  name: 'Process Metrics',
  category: 'record',
  description: 'Samples CPU usage, rss/heap and GC counts alongside every recorded case, then flushes a per-run window summary to .ta/process-metrics.json and renders it as a report section.',
  keywords: ['cpu', 'rss', 'memory', 'gc', 'metrics', 'process'],
  features: [
    { id: 'record-process-metrics:cpu-samples', name: 'CPU samples', description: 'Every record:case event samples user+system CPU microsecond deltas against the previous case, so per-case CPU cost is directly visible.', kind: 'hook' },
    { id: 'record-process-metrics:rss-window', name: 'RSS window', description: 'rss, heapUsed and external are tracked per case and summarized as min/max/avg over the recording window, with per-unit sample counts.', kind: 'hook' },
    { id: 'record-process-metrics:gc-count', name: 'GC count', description: 'A perf_hooks PerformanceObserver counts gc entries during the run with a per-kind breakdown (major/minor/incremental/weakcb) and total GC duration.', kind: 'hook' },
    { id: 'record-process-metrics:window-summary', name: 'Window summary', description: 'record:after flushes window duration, cpu ratio (CPU µs / wall ms), sample totals and GC stats atomically to .ta/process-metrics.json and a report section renders them.', kind: 'report' },
  ],
  register(ctx) {
    const samples: MetricSample[] = [];
    let droppedSamples = 0, caseIdx = 0, startedAtWall = 0, startedAtIso = '', lastWallMs = 0;
    let lastCpu: NodeJS.CpuUsage | null = null;
    let gc: GcStats = { total: 0, byKind: {}, durationMs: 0, available: true };
    let gcObserver: PerformanceObserver | null = null;
    const perUnit = new Map<string, number>();

    const installGcObserver = (): void => {
      if (gcObserver !== null || !gc.available) return;
      try {
        gcObserver = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const detail = (entry as unknown as { detail?: { kind?: unknown } }).detail;
            const kind = typeof detail?.kind === 'number' ? detail.kind : -1;
            const name = gcKindName(kind);
            gc.total++;
            gc.durationMs += entry.duration;
            gc.byKind[name] = (gc.byKind[name] ?? 0) + 1;
          }
        });
        gcObserver.observe({ entryTypes: ['gc'], buffered: true });
      } catch {
        gc.available = false; // 'gc' entries unsupported in this runtime
        gcObserver = null;
      }
    };

    ctx.on('record:before', () => {
      try {
        samples.length = 0;
        droppedSamples = 0;
        caseIdx = 0;
        perUnit.clear();
        startedAtWall = Date.now();
        startedAtIso = new Date().toISOString();
        lastCpu = process.cpuUsage();
        lastWallMs = startedAtWall;
        gc = { total: 0, byKind: {}, durationMs: 0, available: gc.available };
        installGcObserver();
      } catch (err) {
        ctx.log.warn(`record-process-metrics: window reset failed: ${String(err)}`);
      }
    });

    ctx.on('record:case', (payload: unknown) => {
      try {
        const row = caseLike(payload);
        const unit = row !== null && typeof row['unit'] === 'string' ? row['unit'] : 'unknown';
        const now = Date.now();
        const delta = lastCpu !== null ? process.cpuUsage(lastCpu) : { user: 0, system: 0 };
        lastCpu = process.cpuUsage();
        const mem = process.memoryUsage();
        const sample: MetricSample = {
          at: new Date(now).toISOString(), caseIdx, unit: String(unit),
          cpuUserUs: delta.user, cpuSysUs: delta.system, rss: mem.rss,
          heapUsed: mem.heapUsed, external: mem.external, wallSincePrevMs: now - lastWallMs,
        };
        lastWallMs = now;
        if (samples.length < MAX_SAMPLES) samples.push(sample);
        else droppedSamples++;
        perUnit.set(sample.unit, (perUnit.get(sample.unit) ?? 0) + 1);
        caseIdx++;
      } catch {
        // a failed sample must never break recording
      }
    });

    ctx.on('record:after', async () => {
      try {
        const endedAtWall = Date.now();
        const windowMs = Math.max(1, endedAtWall - startedAtWall);
        const cpuUserUs = samples.reduce((n, s) => n + s.cpuUserUs, 0);
        const cpuSysUs = samples.reduce((n, s) => n + s.cpuSysUs, 0);
        const rssValues = samples.map((s) => s.rss);
        const clamp = (n: number): number => (Number.isFinite(n) ? n : 0);
        const summary = {
          generatedAt: new Date().toISOString(),
          window: {
            startedAt: startedAtIso, endedAt: new Date(endedAtWall).toISOString(), durationMs: windowMs,
            cases: caseIdx, samples: samples.length, droppedSamples, truncated: droppedSamples > 0,
            cpuRatio: Number((((cpuUserUs + cpuSysUs) / 1000) / windowMs).toFixed(4)),
            note: 'cpuRatio can exceed 1 on multi-core runs',
          },
          cpu: { userUs: cpuUserUs, sysUs: cpuSysUs, totalUs: cpuUserUs + cpuSysUs },
          rss: {
            min: clamp(Math.min(...rssValues)), max: clamp(Math.max(...rssValues)),
            avg: clamp(Math.round(samples.length ? rssValues.reduce((n, v) => n + v, 0) / samples.length : 0)),
          },
          gc: gc.available ? { ...gc } : { ...gc, note: 'gc entries are not observable in this runtime' },
          perUnit: Object.fromEntries([...perUnit.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)),
          samples: samples.slice(0, MAX_EMITTED_SAMPLES),
        };
        const file = path.join(ctx.config.artifactsDir, 'process-metrics.json');
        await writeJsonAtomic(file, summary);
        ctx.log.info(`process-metrics: ${caseIdx} cases, cpu ratio ${summary.window.cpuRatio}, ${gc.total} gc events -> ${path.basename(file)}`);
      } catch (err) {
        ctx.log.warn(`record-process-metrics: flush failed: ${String(err)}`);
      }
    });

    const section: ReporterSection = {
      id: 'record-process-metrics',
      title: 'Process metrics',
      order: 560,
      description: 'CPU/rss/GC window summary from .ta/process-metrics.json.',
      render: async (rctx: ReportContext): Promise<string> => {
        let data: Record<string, unknown> | null;
        try {
          data = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'process-metrics.json'), 'utf8')) as Record<string, unknown>;
        } catch {
          data = null;
        }
        if (data === null) {
          return '_No process metrics artifact — run `ta record` with this module enabled to fill the metrics section._';
        }
        const window = (data['window'] ?? {}) as Record<string, unknown>;
        const rss = (data['rss'] ?? {}) as Record<string, unknown>;
        const gc = (data['gc'] ?? {}) as Record<string, unknown>;
        const kb = (n: unknown): string => `${Math.round(Number(n ?? 0) / 1024)} KB`;
        const kinds = Object.entries((gc['byKind'] ?? {}) as Record<string, unknown>).map(([k, v]) => `${k} ${String(v)}`).join(', ');
        return [
          '### Process metrics',
          '',
          `- **window: ${String(window['durationMs'] ?? 0)} ms** across ${String(window['cases'] ?? 0)} cases (${String(window['samples'] ?? 0)} samples)`,
          `- cpu ratio: **${String(window['cpuRatio'] ?? 0)}** (user+system µs per wall ms; can exceed 1 on multi-core)`,
          `- rss: min ${kb(rss['min'])} / max ${kb(rss['max'])} / avg ${kb(rss['avg'])}`,
          `- gc events: **${String(gc['total'] ?? 0)}** (${kinds || 'none'}) totalling ${String(gc['durationMs'] ?? 0)} ms`,
          '',
          '_Source: .ta/process-metrics.json (produced during `ta record`)._',
        ].join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
