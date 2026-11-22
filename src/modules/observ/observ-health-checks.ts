import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-health-checks — liveness/readiness probe descriptors for the tool
 * run itself. Liveness is the live process (pid, uptime, rss/heap, node
 * version); readiness checks the artifacts a report depends on; dependency
 * probes cover the filesystem, the process and the module registry. The
 * versioned descriptor is written to .ta/health.json and rendered as a
 * markdown summary table.
 */

const SCHEMA_VERSION = 1;
const PROBE_VERSION = '1.0.0';
const REQUIRED: readonly string[] = ['analysis.json', 'gate.json'];
const OPTIONAL: readonly string[] = ['cases.jsonl', 'diff.json', 'logs.jsonl'];

function mb(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

async function exists(file: string): Promise<boolean> {
  try {
    await fsp.stat(file);
    return true;
  } catch {
    return false;
  }
}

const m: Module = {
  id: 'observ-health-checks',
  name: 'Health Checks',
  category: 'observ',
  description: 'Builds a versioned health descriptor for the current run — liveness of the process, readiness of the artifacts a report needs, and dependency probes — written to .ta/health.json and summarized in the report.',
  keywords: ['health', 'liveness', 'readiness', 'probes', 'observability'],
  features: [
    { id: 'observ-health-checks:liveness', name: 'Liveness probe', description: 'Liveness descriptor built from the live process: pid, uptime in seconds, rss and heapUsed in MB, node version and platform — status "up" while the report is being rendered.', kind: 'report' },
    { id: 'observ-health-checks:readiness', name: 'Readiness probe', description: 'Readiness is "ready" only when analysis.json and gate.json exist in the artifacts dir; missing required files downgrade it to "degraded" and optional artifacts are listed as context.', kind: 'report' },
    { id: 'observ-health-checks:dep-probes', name: 'Dependency probes', description: 'Probes the process, the artifacts directory existence, and the module registry (modules/features counts) — each dependency reports ok plus a human detail line.', kind: 'report' },
    { id: 'observ-health-checks:versioned-schema', name: 'Versioned schema', description: 'The descriptor carries schemaVersion 1 and probeVersion 1.0.0 plus a per-probe version map, so consumers can reject descriptors they do not understand.', kind: 'utility' },
  ],
  register(ctx) {
    const healthFile = path.join(ctx.config.artifactsDir, 'health.json');
    const section: ReporterSection = {
      id: 'observ-health-checks',
      title: 'Health checks',
      order: 840,
      description: 'Liveness/readiness probe descriptor for this run, written to .ta/health.json.',
      render: async (rctx) => {
        try {
          const mem = process.memoryUsage();
          const liveness = {
            probe: PROBE_VERSION,
            status: 'up' as string,
            pid: process.pid,
            uptimeSec: Number(process.uptime().toFixed(1)),
            rss: mb(mem.rss),
            heapUsed: mb(mem.heapUsed),
            nodeVersion: process.version,
            platform: process.platform,
          };
          const present: string[] = [];
          const missing: string[] = [];
          for (const name of [...REQUIRED, ...OPTIONAL]) {
            const file = path.join(rctx.config.artifactsDir, name);
            if (await exists(file)) present.push(name);
            else if (REQUIRED.includes(name)) missing.push(name);
          }
          const readiness = {
            probe: PROBE_VERSION,
            status: missing.length === 0 ? 'ready' : 'degraded',
            required: [...REQUIRED],
            present,
            missing,
          };
          const artifactsDirOk = await exists(rctx.config.artifactsDir);
          const dependencies = [
            { name: 'process', ok: true, detail: `node ${process.version} on ${process.platform}, uptime ${liveness.uptimeSec}s` },
            { name: 'artifacts-dir', ok: artifactsDirOk, detail: rctx.config.artifactsDir },
            { name: 'registry', ok: rctx.stats.modules > 0, detail: `${rctx.stats.modules} modules / ${rctx.stats.features} features` },
          ];
          const degraded = missing.length > 0 || dependencies.some((d) => !d.ok);
          const doc = {
            schemaVersion: SCHEMA_VERSION,
            probeVersion: PROBE_VERSION,
            status: degraded ? 'degraded' : 'healthy',
            checkedAt: new Date().toISOString(),
            liveness,
            readiness,
            dependencies,
          };
          await fsp.mkdir(path.dirname(healthFile), { recursive: true });
          const tmp = `${healthFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
          await fsp.rename(tmp, healthFile);

          const out = [
            '### Health checks',
            '',
            `**status: ${doc.status}** (schema v${SCHEMA_VERSION}, probe v${PROBE_VERSION}) — descriptor at .ta/health.json.`,
            '',
            '| probe | status | detail |',
            '| --- | --- | --- |',
            `| liveness | ${liveness.status} | pid ${liveness.pid}, uptime ${liveness.uptimeSec}s, rss ${liveness.rss}, node ${liveness.nodeVersion} |`,
            `| readiness | ${readiness.status} | required present: ${REQUIRED.filter((n) => present.includes(n)).length}/${REQUIRED.length}${missing.length ? ` — missing ${missing.join(', ')}` : ''} |`,
            ...dependencies.map((d) => `| dep: ${d.name} | ${d.ok ? 'ok' : 'fail'} | ${d.detail} |`),
            '',
            `- optional artifacts seen: ${OPTIONAL.filter((n) => present.includes(n)).join(', ') || 'none'}`,
            `- run \`ta analyze\` and \`ta gate\` to make readiness green.`,
            '',
          ];
          return out.join('\n');
        } catch (err) {
          return `_Health probe failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
