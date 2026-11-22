/**
 * pipeline.ts — `go`: the full verification pipeline in one shot.
 *
 *   tsa go <id> [--stop-on diff|gate|never] [--skip stage,stage] [--json]
 *
 * Stages: build -> diff -> bench -> gate -> report. Each stage's timing,
 * verdict and artifacts are collected; failure (per --stop-on) aborts before
 * anything destructive (enable is NEVER automatic — a human or agent calls
 * it explicitly after reviewing the report).
 */

import { resolvePortDir, readMeta, term } from "./util.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit } from "./stateaudit.js";
import { cmdBuild } from "./build.js";
import { cmdDiff } from "./diff.js";
import { cmdBench } from "./bench.js";
import { cmdGate } from "./gate.js";
import { cmdReport } from "./report.js";

export interface StageResult {
  stage: string;
  ok: boolean;
  ms: number;
  summary: string;
  artifacts: string[];
}

export async function cmdGo(opts: { port: string; stopOn?: string; skip?: string[]; json?: boolean }): Promise<any> {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const stopOn = opts.stopOn ?? cfg.get("pipeline.stopOn", "gate");
  const skip = new Set(opts.skip ?? []);
  const stages: StageResult[] = [];

  const run = async (stage: string, fn: () => any): Promise<boolean> => {
    const t0 = Date.now();
    try {
      const res = await fn();
      stages.push({ stage, ok: true, ms: Date.now() - t0, summary: summarize(stage, res), artifacts: [] });
      return true;
    } catch (e: any) {
      stages.push({ stage, ok: false, ms: Date.now() - t0, summary: String(e?.message ?? e).slice(0, 160), artifacts: [] });
      return false;
    }
  };

  if (!skip.has("build")) {
    const ok = await run("build", () => cmdBuild({ port: opts.port, typecheck: true, json: true }));
    if (!ok && stopOn !== "never") return finish(meta.id, stages, false, opts);
  }
  if (!skip.has("diff")) {
    let verdict = false;
    await run("diff", () => {
      const d = cmdDiff({ port: opts.port, json: true });
      verdict = d.failed === 0 && d.missing === 0 && (d.staleKnown ?? []).length === 0;
      if (!verdict) throw new Error(`diff is not clean: ${d.passed}/${d.total}`);
      return d;
    });
    if (!verdict && stopOn !== "never") return finish(meta.id, stages, false, opts);
  }
  if (!skip.has("bench")) {
    await run("bench", () => cmdBench({ port: opts.port, json: true }));
  }
  if (!skip.has("gate")) {
    let gatePassed = false;
    await run("gate", async () => {
      const g = await cmdGate({ port: opts.port, json: true });
      gatePassed = g.passed || g.counts?.fail === 0;
      if (!gatePassed) throw new Error(`gate failed: ${(g.failed ?? []).join(", ")}`);
      return g;
    });
    if (!gatePassed && stopOn === "gate") return finish(meta.id, stages, false, opts);
  }
  if (!skip.has("report")) {
    await run("report", () => cmdReport({ port: opts.port, format: ["markdown", "json"], json: true }));
  }

  bumpCounter(cwd, "gate"); // go runs a full gate; count it
  updateUnit(cwd, meta.id, {});
  audit(cwd, [{ action: "go", target: meta.id, detail: stages.map((s) => `${s.stage}:${s.ok ? "ok" : "fail"}`).join(" ") }]);
  return finish(meta.id, stages, true, opts);
}

function summarize(stage: string, res: any): string {
  switch (stage) {
    case "build":
      return `${res.bytes} bytes in ${res.ms}ms${res.typecheck ? (res.typecheck.ok ? " (typecheck clean)" : " (typecheck FAILED)") : ""}`;
    case "diff":
      return `${res.passed}/${res.total} cases matched`;
    case "bench":
      return `geomean ${isFinite(res.geometricMeanSpeedup) ? res.geometricMeanSpeedup.toFixed(2) : "n/a"}x`;
    case "gate":
      return res.passed ? `pass (${res.counts.pass}/${res.results.length})` : `fail (${(res.failed ?? []).join(",")})`;
    case "report":
      return (res.written ?? []).join(", ") || "rendered";
    default:
      return "";
  }
}

function finish(id: string, stages: StageResult[], ok: boolean, opts: { json?: boolean }): any {
  const totalMs = stages.reduce((a, s) => a + s.ms, 0);
  const out = { port: id, ok, stages, totalMs };
  if (!opts.json) {
    console.log(`go ${id}: ${ok ? term.ok("all stages green") : term.err("stopped on a failing stage")} (${totalMs}ms)`);
    for (const s of stages) {
      console.log(`  ${s.ok ? term.ok("ok  ") : term.err("FAIL")} ${s.stage.padEnd(8)} ${s.summary}`);
    }
    if (ok) console.log(`  next: review, then tsa enable ${id}`);
    else console.log(`  next: fix the failing stage, then re-run tsa go ${id}`);
  }
  if (!ok && !opts.json) process.exitCode = 1;
  return out;
}
