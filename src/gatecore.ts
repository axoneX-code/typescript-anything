/**
 * gatecore.ts — runs the 40-rule GATE registry against a port and produces
 * the gate verdict (the definition of done before enable).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, resolvePortDir, readJsonlSync, countLines, readJsonSync, execOut } from "./util.js";
import { GATE_RULES } from "./gaterules.js";
import type { GateCtx, GateResult, GateRule, DiffSummaryLite } from "./contracts.js";
import { loadConfigLegacy } from "./config.js";
import { isStale } from "./fingerprint.js";
import { hasMarked } from "./markers.js";

export interface GateRun {
  port: string;
  passed: boolean;
  counts: { pass: number; fail: number; warn: number; skip: number };
  results: { id: string; name: string; severity: string; category: string; passed: boolean; metric?: string; expected?: string; actual?: string; details?: string[]; fix?: string; docs: string }[];
  failed: string[];
  warned: string[];
  ms: number;
}

export function buildGateCtx(cwd: string, portId: string): GateCtx {
  const portDir = resolvePortDir(portId);
  const meta = readMeta(portDir);
  const cfg = loadConfigLegacy(cwd);

  const portTs = path.join(portDir, "port.ts");
  const modulePath = meta.module ? path.resolve(meta.module) : "";
  const sourceLoc = modulePath && fs.existsSync(modulePath) ? countLines(modulePath) : 0;
  const portLoc = fs.existsSync(portTs) ? countLines(portTs) : 0;

  const diffPath = path.join(portDir, "diff.json");
  let diff: DiffSummaryLite | null = null;
  if (fs.existsSync(diffPath)) {
    try {
      const d = readJsonSync(diffPath);
      diff = {
        total: d.total ?? 0,
        passed: d.passed ?? 0,
        failed: d.failed ?? 0,
        missing: d.missing ?? 0,
        staleKnown: Array.isArray(d.staleKnown) ? (d.staleKnown as unknown[]).length : 0,
        stalled: !!d.stalled,
      };
    } catch {
      diff = null;
    }
  }

  const benchLite = (() => {
    try {
      const benchPath = path.join(portDir, "bench.json");
      if (!fs.existsSync(benchPath)) return null;
      const b = readJsonSync(benchPath);
      return {
        fns: (b.rows ?? []).map((r: any) => ({ fn: r.fn, origNs: r.originalNs, portNs: r.portNs, speedup: r.speedup })),
        geoSpeedup: b.geometricMeanSpeedup ?? NaN,
        significant: (b.significant ?? 0) > 0,
        samples: b.samples?.port ?? 0,
      };
    } catch {
      return null;
    }
  })();

  const casesPath = path.join(portDir, "cases.jsonl");
  const casesCount = fs.existsSync(casesPath) ? readJsonlSync(casesPath).length : 0;
  const okCases: { [fn: string]: number } = diff
    ? (fs.existsSync(diffPath) ? (readJsonSync(diffPath).okCases ?? {}) : {})
    : {};

  const st = isStale(portDir, cwd);

  const readText = (rel: string): string | undefined => {
    try {
      const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
      if (!fs.existsSync(abs)) return undefined;
      return fs.readFileSync(abs, "utf8") as string;
    } catch {
      return undefined;
    }
  };

  return {
    cwd,
    port: portId,
    portDir,
    meta,
    accessor: cfg.accessor,
    portLoc,
    sourceLoc,
    casesCount,
    okCases,
    diff,
    bench: benchLite,
    enabled: !!meta.enabled,
    markerOk: !!meta.enabled && modulePath ? hasMarked(modulePath, meta.id) : true,
    staleRecording: st.stale,
    readText,
    exec: (cmd: string, args: string[], opts?: { timeoutMs?: number }) => execOut(cmd, args, { cwd, timeoutMs: opts?.timeoutMs }),
  };
}

export async function runGates(cwd: string, portId: string, opts: { only?: string[]; skip?: string[] } = {}): Promise<GateRun> {
  const t0 = Date.now();
  const ctx = buildGateCtx(cwd, portId);
  const off = loadConfigLegacy(cwd).accessor.get<string[]>("gate.off", []);
  const results: GateRun["results"] = [];
  const failed: string[] = [];
  const warned: string[] = [];
  let pass = 0;
  let fail = 0;
  let warn = 0;
  let skip = 0;

  const ordered: GateRule[] = GATE_RULES.filter((r) => {
    if (off.includes(r.id)) return false;
    if (opts.skip?.includes(r.id)) return false;
    if (opts.only && opts.only.length > 0 && !opts.only.includes(r.id)) return false;
    return true;
  });

  for (const rule of ordered) {
    let res: GateResult | undefined;
    try {
      const out = rule.run(ctx);
      res = out && typeof (out as Promise<GateResult>).then === "function" ? await (out as Promise<GateResult>) : (out as GateResult);
    } catch (e: any) {
      res = { passed: false, metric: `threw: ${String(e?.message ?? e).slice(0, 200)}` };
    }
    if (res === undefined || res === null) {
      skip++;
      results.push({ id: rule.id, name: rule.name, severity: rule.severity, category: rule.category, passed: false, metric: "no result", docs: rule.docs });
      continue;
    }
    const passed = !!res.passed;
    if (passed) {
      pass++;
    } else if (rule.severity === "warn") {
      warn++;
      warned.push(rule.id);
    } else {
      fail++;
      failed.push(rule.id);
    }
    results.push({
      id: rule.id,
      name: rule.name,
      severity: rule.severity,
      category: rule.category,
      passed,
      metric: res.metric,
      expected: res.expected,
      actual: res.actual,
      details: res.details,
      fix: res.fix,
      docs: rule.docs,
    });
  }

  const passedAll = fail === 0;
  return {
    port: portId,
    passed: passedAll,
    counts: { pass, fail, warn, skip },
    results,
    failed,
    warned,
    ms: Date.now() - t0,
  };
}
