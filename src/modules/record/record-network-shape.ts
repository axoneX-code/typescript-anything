import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * record-network-shape — derives the shape of fetch/net call evidence from
 * recorded cases: URLs (http(s) strings, href fields, codec-url rows), methods
 * (explicit fields and route-shaped unit labels), numeric statuses and duration
 * fields, tallied per URL and flushed to .ta/network-shape.json plus a report
 * section.
 */
const MAX_WALK_DEPTH = 6;
const MAX_WALK_BREADTH = 64;
const MAX_DURATIONS = 5000;
const TOP_URLS_EMITTED = 50;
const METHOD_RE = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/i;

interface UrlShape { hits: number; methods: Record<string, number>; statuses: Record<string, number>; durations: number[] }
interface ScanAccumulator { urls: string[]; methods: string[]; statuses: number[]; durations: number[] }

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

function scanValue(value: unknown, depth: number, acc: ScanAccumulator): void {
  if (depth > MAX_WALK_DEPTH || value === null) return;
  if (typeof value === 'string') {
    if (/^https?:\/\//i.test(value) && value.length < 2048) acc.urls.push(value);
    return;
  }
  if (typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, MAX_WALK_BREADTH)) scanValue(item, depth + 1, acc);
    return;
  }
  const o = value as Record<string, unknown>;
  const inner = o['$codec'] === 'codec-url' && o['v'] && typeof o['v'] === 'object' ? (o['v'] as Record<string, unknown>) : null;
  if (inner !== null && typeof inner['href'] === 'string') acc.urls.push(inner['href']);
  for (const key of ['url', 'href']) {
    const v = o[key];
    if (typeof v === 'string' && /^https?:\/\//i.test(v)) acc.urls.push(v);
  }
  if (typeof o['method'] === 'string' && o['method'].length < 16) acc.methods.push(o['method'].toUpperCase());
  if (typeof o['status'] === 'number' && Number.isInteger(o['status']) && o['status'] >= 100 && o['status'] <= 599) acc.statuses.push(o['status']);
  for (const key of ['durationMs', 'elapsedMs', 'duration']) {
    const v = o[key];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) acc.durations.push(v);
  }
  let scanned = 0;
  for (const [key, v] of Object.entries(o)) {
    if (scanned >= MAX_WALK_BREADTH) break;
    if (key === '$codec' || key === 'v') continue; // codec wrappers already handled above
    scanned++;
    scanValue(v, depth + 1, acc);
  }
}

function statsOf(values: number[]): Record<string, number> {
  if (values.length === 0) return { count: 0 };
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((n, v) => n + v, 0);
  const pct = (p: number): number => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    count: sorted.length, min: Number(sorted[0].toFixed(2)), max: Number(sorted[sorted.length - 1].toFixed(2)),
    avg: Number((sum / sorted.length).toFixed(2)), p50: Number(pct(50).toFixed(2)), p95: Number(pct(95).toFixed(2)),
  };
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const m: Module = {
  id: 'record-network-shape',
  name: 'Network Shape',
  category: 'record',
  description: 'Records the shape of network call evidence alongside cases — per-URL hit counts, method and status-class histograms, and duration stats — flushed to .ta/network-shape.json and rendered as a report section.',
  keywords: ['network', 'fetch', 'http', 'url', 'status', 'duration', 'shape'],
  features: [
    { id: 'record-network-shape:url-tally', name: 'URL tally', description: 'Every record:case scan walks the input/output/meta trees for http(s) strings, href fields and codec-url rows, tallying hits per URL.', kind: 'hook' },
    { id: 'record-network-shape:method-histogram', name: 'Method histogram', description: 'Methods are collected from explicit method fields and route-shaped unit labels (GET /users…) into a per-URL and global method histogram.', kind: 'hook' },
    { id: 'record-network-shape:status-classes', name: 'Status classes', description: 'Numeric status fields (100–599) are tallied per URL and rolled up into 2xx/3xx/4xx/5xx class histograms.', kind: 'hook' },
    { id: 'record-network-shape:duration-stats', name: 'Duration stats', description: 'Per-URL and overall duration stats (min/max/avg/p50/p95) from duration fields are flushed to .ta/network-shape.json and rendered in the report section.', kind: 'report' },
  ],
  register(ctx) {
    const urls = new Map<string, UrlShape>();
    const methodHistogram: Record<string, number> = {};
    const statusClassHistogram: Record<string, number> = {};
    let durations: number[] = [];
    let calls = 0;
    let scannedCases = 0;

    ctx.on('record:case', (payload: unknown) => {
      try {
        const row = caseLike(payload);
        if (row === null) return;
        scannedCases++;
        const acc: ScanAccumulator = { urls: [], methods: [], statuses: [], durations: [] };
        scanValue(row['input'], 0, acc);
        scanValue(row['output'], 0, acc);
        scanValue(row['meta'], 0, acc);
        if (typeof row['unit'] === 'string') {
          const viaUnit = METHOD_RE.exec(row['unit']);
          if (viaUnit !== null) acc.methods.push(viaUnit[1].toUpperCase());
        }
        if (acc.urls.length === 0 && acc.methods.length === 0 && acc.statuses.length === 0) return;
        calls++;
        const shapes = acc.urls.slice(0, MAX_WALK_BREADTH).map((u) => {
          const shape = urls.get(u) ?? { hits: 0, methods: {}, statuses: {}, durations: [] };
          shape.hits++;
          urls.set(u, shape);
          return shape;
        });
        for (const method of acc.methods) {
          methodHistogram[method] = (methodHistogram[method] ?? 0) + 1;
          for (const shape of shapes) shape.methods[method] = (shape.methods[method] ?? 0) + 1;
        }
        for (const status of acc.statuses) {
          const cls = `${Math.floor(status / 100)}xx`;
          statusClassHistogram[cls] = (statusClassHistogram[cls] ?? 0) + 1;
          for (const shape of shapes) shape.statuses[String(status)] = (shape.statuses[String(status)] ?? 0) + 1;
        }
        for (const duration of acc.durations) {
          if (durations.length < MAX_DURATIONS) durations.push(duration);
          for (const shape of shapes) if (shape.durations.length < MAX_DURATIONS) shape.durations.push(duration);
        }
      } catch {
        // a failed scan must never break recording
      }
    });

    ctx.on('record:after', async () => {
      try {
        const ranked = [...urls.entries()].sort((a, b) => b[1].hits - a[1].hits).slice(0, TOP_URLS_EMITTED);
        const artifact = {
          generatedAt: new Date().toISOString(), calls, scannedCases, urlCount: urls.size,
          methodHistogram, statusClassHistogram, overallDurations: statsOf(durations),
          urls: ranked.map(([url, shape]) => ({ url, hits: shape.hits, methods: shape.methods, statuses: shape.statuses, durations: statsOf(shape.durations) })),
          note: 'shapes are derived from recorded case trees: http(s) strings, href fields, codec-url rows, method/status/duration fields and route-shaped unit labels',
        };
        const file = path.join(ctx.config.artifactsDir, 'network-shape.json');
        await writeJsonAtomic(file, artifact);
        ctx.log.info(`network-shape: ${calls} call shape(s) across ${urls.size} url(s) -> ${path.basename(file)}`);
      } catch (err) {
        ctx.log.warn(`record-network-shape: flush failed: ${String(err)}`);
      }
      durations = [];
    });

    const section: ReporterSection = {
      id: 'record-network-shape',
      title: 'Network shape',
      order: 620,
      description: 'URL/method/status/duration shape of network call evidence, from .ta/network-shape.json.',
      render: async (rctx: ReportContext): Promise<string> => {
        let data: Record<string, unknown> | null = null;
        try { data = JSON.parse(await fsp.readFile(path.join(rctx.config.artifactsDir, 'network-shape.json'), 'utf8')) as Record<string, unknown>; } catch { /* no artifact yet */ }
        if (data === null) {
          return '_No network shape artifact — run `ta record` with this module enabled to capture call shapes._';
        }
        const rows = Array.isArray(data['urls']) ? (data['urls'] as Array<Record<string, unknown>>) : [];
        if (rows.length === 0) {
          return ['### Network shape', '', '- **no network call evidence** found in the recorded cases.', ''].join('\n');
        }
        const methods = (data['methodHistogram'] ?? {}) as Record<string, unknown>;
        const classes = (data['statusClassHistogram'] ?? {}) as Record<string, unknown>;
        const overall = (data['overallDurations'] ?? {}) as Record<string, unknown>;
        const lines: string[] = [
          '### Network shape', '',
          `- **${String(data['calls'] ?? 0)} call shape(s)** across ${String(data['urlCount'] ?? 0)} URL(s) (${String(data['scannedCases'] ?? 0)} cases scanned)`,
          `- methods: ${Object.entries(methods).map(([k, v]) => `${k} ${String(v)}`).join(', ') || 'none observed'}`,
          `- status classes: ${Object.entries(classes).map(([k, v]) => `${k} ${String(v)}`).join(', ') || 'none observed'}`,
          `- durations: avg ${String(overall['avg'] ?? '—')} ms / p95 ${String(overall['p95'] ?? '—')} ms over ${String(overall['count'] ?? 0)} observation(s)`, '',
          '| url | hits | methods | statuses | avg ms |', '| --- | --- | --- | --- | --- |',
        ];
        for (const row of rows.slice(0, 15)) {
          const d = (row['durations'] ?? {}) as Record<string, unknown>;
          lines.push(`| ${String(row['url'] ?? '?')} | ${String(row['hits'] ?? 0)} | ${Object.keys((row['methods'] ?? {}) as Record<string, unknown>).join('/') || '—'} | ${Object.keys((row['statuses'] ?? {}) as Record<string, unknown>).join('/') || '—'} | ${String(d['avg'] ?? '—')} |`);
        }
        lines.push('', '_Source: .ta/network-shape.json (derived from recorded cases)._');
        return lines.join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
