/**
 * bench: time the port against the recorded original timings — with real
 * statistics.
 *
 *   tsa bench <id> [--budget 300] [--json]
 *
 * The original side comes from bench-orig.json (+ bench-orig-samples.json when
 * present). The port side is timed with the same methodology (benchport
 * driver, which also records per-iteration samples). On top of the means the
 * command computes:
 *   - percentiles p50/p90/p99 per side
 *   - coefficient of variation and outlier counts
 *   - Welch t-test on the samples (is the speedup statistically real?)
 *   - geometric-mean speedup + per-function speedups
 *   - regression verdict vs bench.regressionFloor
 *   - optional exports: speedscope JSON + chrome trace (bench.exportProf)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, resolvePortDir, writeJsonSync, spawnNode, compilePort, fmtX, readJsonSync, readJsonlSync, quantile, stdev, cv, iqrOutliers, welchTTest, mean } from "./util.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit } from "./stateaudit.js";

export interface BenchRow {
  fn: string;
  originalNs: number;
  portNs: number;
  speedup: number;
  origP50: number;
  origP90: number;
  origP99: number;
  portP50: number;
  portP90: number;
  portP99: number;
  cvOrig: number;
  cvPort: number;
  outliersOrig: number;
  outliersPort: number;
  pValue?: number;
}

export function cmdBench(opts: { port: string; budget?: number; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const budget = opts.budget ?? cfg.get("bench.budgetMs", 300);

  const orig = meta.originalBench;
  if (!orig) throw new Error(`no original timings (bench-orig.json / meta.originalBench); run tsa record first`);

  const jsPath = compilePort(portDir);
  const outPath = path.join(portDir, "bench-port.json");
  const samplesPath = path.join(portDir, "bench-port-samples.json");
  const driver = path.join(__dirname, "drivers", "benchport.js");
  const r = spawnNode([driver, jsPath, path.join(portDir, "cases.jsonl"), outPath, String(budget), samplesPath]);
  if (!r.ok) throw new Error(`bench driver failed:\n${r.stderr}\n${r.stdout}`);
  const portBench = JSON.parse(fs.readFileSync(outPath, "utf8"));
  const portSamples: Record<string, number[]> = fs.existsSync(samplesPath) ? readJsonSync(samplesPath) : {};
  const origSamplesPath = path.join(portDir, "bench-orig-samples.json");
  const origSamples: Record<string, number[]> = fs.existsSync(origSamplesPath) ? readJsonSync(origSamplesPath) : {};

  const rows: BenchRow[] = [];
  let logSum = 0;
  let n = 0;
  let significantCount = 0;
  for (const fn of Object.keys(orig)) {
    const o = orig[fn];
    const p = portBench[fn];
    const speedup = isFinite(o) && isFinite(p) && p > 0 ? o / p : NaN;
    if (isFinite(speedup) && speedup > 0) {
      logSum += Math.log(speedup);
      n++;
    }
    const os = origSamples[fn] ?? [];
    const ps = portSamples[fn] ?? [];
    let pValue: number | undefined;
    if (os.length >= 5 && ps.length >= 5) {
      const t = welchTTest(os, ps);
      if (Number.isFinite(t.p)) pValue = t.p;
    }
    if (pValue !== undefined && pValue < cfg.get("bench.alpha", 0.05)) significantCount++;
    rows.push({
      fn,
      originalNs: o,
      portNs: p,
      speedup,
      origP50: quantile(os, 0.5),
      origP90: quantile(os, 0.9),
      origP99: quantile(os, 0.99),
      portP50: quantile(ps, 0.5),
      portP90: quantile(ps, 0.9),
      portP99: quantile(ps, 0.99),
      cvOrig: cv(os),
      cvPort: cv(ps),
      outliersOrig: iqrOutliers(os),
      outliersPort: iqrOutliers(ps),
      pValue,
    });
  }
  const geoMean = n > 0 ? Math.exp(logSum / n) : NaN;
  const regression = isFinite(geoMean) ? geoMean < cfg.get("bench.regressionFloor", 0.9) : true;

  const result = {
    unit: meta.id,
    rows,
    geometricMeanSpeedup: geoMean,
    budgetMs: budget,
    samples: { orig: Object.keys(origSamples).length, port: Object.keys(portSamples).length },
    significant: significantCount,
    regression,
  };
  writeJsonSync(path.join(portDir, "bench.json"), result);

  // optional profiler exports
  if (cfg.get("bench.exportProf", false)) {
    writeJsonSync(path.join(portDir, "bench.speedscope.json"), speedscopeDoc(rows));
    writeJsonSync(path.join(portDir, "bench.trace.json"), chromeTraceDoc(rows));
  }

  bumpCounter(cwd, "bench");
  updateUnit(cwd, meta.id, { lastBench: { geoSpeedup: geoMean, at: new Date().toISOString() } });
  audit(cwd, [{ action: "bench", target: meta.id, detail: `${fmtX(geoMean)} geomean${regression ? " (REGRESSION)" : ""}` }]);

  if (!opts.json) {
    console.log(`bench ${meta.id}:`);
    for (const row of rows) {
      const sig = row.pValue !== undefined && row.pValue < 0.05 ? " *" : "";
      console.log(
        `  ${row.fn.padEnd(28)} ${(row.originalNs / 1000).toFixed(1)}us -> ${(row.portNs / 1000).toFixed(2)}us/call  ${fmtX(row.speedup)}${sig}`,
      );
      if (row.portP99 > 0 && Number.isFinite(row.portP99)) {
        console.log(`    p50/p90/p99 port: ${(row.portP50 / 1000).toFixed(2)}/${(row.portP90 / 1000).toFixed(2)}/${(row.portP99 / 1000).toFixed(2)}us  cv ${(row.cvPort * 100 || 0).toFixed(0)}%`);
      }
    }
    console.log(`  geometric mean speedup: ${fmtX(geoMean)} (port-side timings on this machine)`);
    if (regression) console.log(`  WARNING: port is slower than the configured floor (${cfg.get("bench.regressionFloor", 0.9)}x)`);
  }
  return result;
}

function speedscopeDoc(rows: BenchRow[]): unknown {
  const frames = rows.flatMap((r) => [
    { name: `${r.fn} (original)` },
    { name: `${r.fn} (port)` },
  ]);
  const events: { frame: number; at: number; type: "O" | "C" }[] = [];
  let at = 0;
  rows.forEach((r, i) => {
    const origMs = Math.max(1, Math.round(r.originalNs / 1e6));
    const portMs = Math.max(1, Math.round(r.portNs / 1e6));
    events.push({ frame: i * 2, at, type: "O" });
    events.push({ frame: i * 2, at: at + origMs, type: "C" });
    at += origMs;
    events.push({ frame: i * 2 + 1, at, type: "O" });
    events.push({ frame: i * 2 + 1, at: at + portMs, type: "C" });
    at += portMs;
  });
  return {
    $schema: "https://www.speedscope.app/schema.json",
    exported: { profile: "typescript-anything bench" },
    shared: { frames },
    profiles: [
      { type: "evented", name: "orig vs port per function", unit: "milliseconds", startValue: 0, endValue: at, events },
    ],
  };
}

function chromeTraceDoc(rows: BenchRow[]): unknown {
  const traceEvents: Record<string, unknown>[] = [];
  let ts = 0;
  rows.forEach((r) => {
    const origUs = Math.max(1, Math.round(r.originalNs / 1000));
    const portUs = Math.max(1, Math.round(r.portNs / 1000));
    traceEvents.push({ name: `tsa: ${r.fn} (original)`, ph: "X", ts, dur: origUs, pid: 1, tid: 1, args: { ns: r.originalNs } });
    ts += origUs;
    traceEvents.push({ name: `tsa: ${r.fn} (port)`, ph: "X", ts, dur: portUs, pid: 1, tid: 1, args: { ns: r.portNs } });
    ts += portUs;
  });
  return { traceEvents };
}

/** Read a bench.json summary for reports/gates (never throws). */
export function benchSummaryLite(portDir: string): { fns: { fn: string; origNs: number; portNs: number; speedup: number }[]; geoSpeedup: number; significant: boolean; pValue?: number; samples: number } | null {
  const f = path.join(portDir, "bench.json");
  if (!fs.existsSync(f)) return null;
  try {
    const b = readJsonSync(f);
    return {
      fns: (b.rows ?? []).map((r: any) => ({ fn: r.fn, origNs: r.originalNs, portNs: r.portNs, speedup: r.speedup })),
      geoSpeedup: b.geometricMeanSpeedup,
      significant: (b.significant ?? 0) > 0,
      samples: b.samples?.port ?? 0,
    };
  } catch {
    return null;
  }
}

export function benchHistoryTail(portDir: string, n = 5): { geo: number; at: string }[] {
  const f = path.join(portDir, "bench-history.jsonl");
  if (!fs.existsSync(f)) return [];
  const rows = readJsonlSync(f) as { geo: number; at: string }[];
  return rows.slice(-n);
}
