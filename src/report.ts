/**
 * report.ts — build the ReportDoc and render it through the 13-renderer
 * registry.
 *
 *   tsa report [<id>] [--format term,json,jsonl,markdown,html,sarif,junit,csv,mermaid,dot,speedscope,chrome-trace,text]
 *              [--out DIR|FILE] [--all-formats] [--json]
 *
 * Reports aggregate every port's diff/bench/gate state plus the audit tail,
 * doctor snapshots, and the feature index. Output lands in .tsa/report/
 * (one file per format) or --out.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { VERSION, TOOL_NAME, listPortIds, resolvePortDir, readMeta, readJsonSync, nowIso, readJsonlSync } from "./util.js";
import { RENDERERS } from "./renderers.js";
import type { ReportDoc, PortSummary, DiffSummaryLite } from "./contracts.js";
import { evidenceCounts } from "./evidence.js";
import { loadConfigLegacy } from "./config.js";
import { readAudit, readState } from "./stateaudit.js";
import { featureIndex } from "./featureindex.js";

function diffLite(portDir: string): DiffSummaryLite | null {
  const f = path.join(portDir, "diff.json");
  if (!fs.existsSync(f)) return null;
  try {
    const d = readJsonSync(f);
    return {
      total: d.total ?? 0,
      passed: d.passed ?? 0,
      failed: d.failed ?? 0,
      missing: d.missing ?? 0,
      staleKnown: Array.isArray(d.staleKnown) ? (d.staleKnown as unknown[]).length : 0,
      stalled: !!d.stalled,
    };
  } catch {
    return null;
  }
}

function benchLite(portDir: string): PortSummary["bench"] {
  const f = path.join(portDir, "bench.json");
  if (!fs.existsSync(f)) return null;
  try {
    const b = readJsonSync(f);
    return {
      fns: (b.rows ?? []).map((r: any) => ({ fn: r.fn, origNs: r.originalNs, portNs: r.portNs, speedup: r.speedup })),
      geoSpeedup: b.geometricMeanSpeedup ?? NaN,
      significant: (b.significant ?? 0) > 0,
      samples: b.samples?.port ?? 0,
    };
  } catch {
    return null;
  }
}

function gateLite(portDir: string): PortSummary["gate"] {
  const f = path.join(portDir, "gate.json");
  if (!fs.existsSync(f)) return null;
  try {
    const g = readJsonSync(f);
    return {
      passed: !!g.passed,
      counts: g.counts ?? { pass: 0, fail: 0, warn: 0, skip: 0 },
      failed: g.failed ?? [],
      warned: g.warned ?? [],
    };
  } catch {
    return null;
  }
}

export function buildReportDoc(cwd: string, command: string, portIds?: string[]): ReportDoc {
  const ids = portIds ?? listPortIds(cwd);
  const ports: PortSummary[] = [];
  for (const id of ids) {
    try {
      const portDir = resolvePortDir(id);
      const meta = readMeta(portDir);
      const ec = evidenceCounts(portDir);
      ports.push({
        port: meta.id,
        lang: meta.lang,
        module: meta.module,
        functions: (meta.functions ?? []).map((f) => f.name),
        recorded: meta.recorded,
        diff: diffLite(portDir),
        bench: benchLite(portDir),
        gate: gateLite(portDir),
        enabled: !!meta.enabled,
        canaryPct: meta.canaryPct ?? 100,
        evidenceCount: ec.evidence,
        unknowns: ec.unknowns,
      });
    } catch {
      /* skip broken ports */
    }
  }
  const state = readState(cwd);
  const auditRows = readAudit(cwd, 30).map((r) => ({ ts: r.ts, actor: r.actor, action: r.action, target: r.target, hash: String(r.hash).slice(0, 12) }));
  const fi = featureIndex();
  return {
    tool: TOOL_NAME,
    version: VERSION,
    generatedAt: nowIso(),
    cwd,
    command,
    ports,
    audit: auditRows,
    features: { count: fi.count, categories: fi.categories },
    meta: {
      unitsTotal: ids.length,
      enabled: ids.filter((id) => state.units[id]?.enabled).length,
      counters: state.counters as unknown as Record<string, number>,
    },
  };
}

export function cmdReport(opts: { port?: string; format?: string[]; out?: string; all?: boolean; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const ids = opts.port ? [opts.port] : listPortIds(cwd);
  const doc = buildReportDoc(cwd, "report", ids);

  const formats = opts.all
    ? RENDERERS.map((r) => r.id)
    : opts.format ?? (cfg.get("report.formats", ["term"] as string[]));
  const reportDir = path.join(process.cwd(), ".tsa", "report");
  const outBase = opts.out ?? cfg.get("report.out", null as string | null) ?? reportDir;

  const written: string[] = [];
  for (const fmt of formats) {
    const renderer = RENDERERS.find((r) => r.id === fmt);
    if (!renderer) throw new Error(`unknown format: ${fmt} (available: ${RENDERERS.map((r) => r.id).join(", ")})`);
    const text = renderer.render(doc);
    const target = path.extname(outBase) ? (formats.length === 1 ? outBase : outBase.replace(/\.[^.]+$/, "") + renderer.ext) : path.join(outBase, `report-${renderer.id}${renderer.ext}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    written.push(path.relative(cwd, target));
    if (fmt === "term" && !opts.json) {
      console.log(text);
    }
  }

  if (!opts.json && formats.filter((f) => f !== "term").length > 0) {
    for (const w of written) console.log(`  wrote ${w}`);
  }
  return { ports: doc.ports.length, formats, written };
}

/** REPORT.md for a single port (kept for TASK/loop compatibility). */
export function cmdReportPort(opts: { port: string; json?: boolean }): any {
  const cwd = process.cwd();
  const doc = buildReportDoc(cwd, "report", [opts.port]);
  const md = RENDERERS.find((r) => r.id === "markdown");
  const portDir = resolvePortDir(opts.port);
  const target = path.join(portDir, "REPORT.md");
  if (md) fs.writeFileSync(target, md.render(doc));
  if (!opts.json) console.log(`report: wrote ${path.relative(cwd, target)}`);
  return { port: opts.port, target };
}
