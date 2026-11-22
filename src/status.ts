/**
 * status.ts — all ports at a glance (state, verification, rollout).
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { listPortIds, resolvePortDir, readMeta, readJsonSync, term, table, fmtX } from "./util.js";
import { readState } from "./stateaudit.js";

export function cmdStatus(opts: { json?: boolean }): any {
  const cwd = process.cwd();
  const ids = listPortIds(cwd);
  const state = readState(cwd);
  const rows: any[] = [];
  for (const id of ids) {
    try {
      const portDir = resolvePortDir(id);
      const meta = readMeta(portDir);
      const diffFile = path.join(portDir, "diff.json");
      const diff = fs.existsSync(diffFile) ? readJsonSync(diffFile) : null;
      const benchFile = path.join(portDir, "bench.json");
      const bench = fs.existsSync(benchFile) ? readJsonSync(benchFile) : null;
      const gateFile = path.join(portDir, "gate.json");
      const gate = fs.existsSync(gateFile) ? readJsonSync(gateFile) : null;
      const u = state.units[id];
      rows.push({
        port: meta.id,
        lang: meta.lang ?? "js",
        fns: (meta.functions ?? []).length,
        recorded: meta.recorded ?? 0,
        diff: diff ? `${diff.passed ?? 0}/${diff.total ?? 0}` : "-",
        diffPass: diff ? (diff.failed ?? 1) === 0 : false,
        speedup: bench ? fmtX(bench.geometricMeanSpeedup ?? NaN) : "-",
        gate: gate ? (gate.passed ? term.ok("PASS") : term.err("FAIL")) : "-",
        enabled: !!meta.enabled,
        canary: (meta.canaryPct ?? 100) + "%",
        streak: u?.failStreak ?? 0,
      });
    } catch {
      rows.push({ port: id, error: "bad meta.json" });
    }
  }
  if (!opts.json) {
    console.log(`status: ${rows.length} ports, ${rows.filter((r) => r.enabled).length} enabled (TSA_DISABLE=${process.env.TSA_DISABLE ?? "unset"})`);
    if (rows.length > 0) {
      const view = [["port", "fns", "cases", "diff", "speedup", "gate", "enabled", "canary", "streak"]];
      for (const r of rows) {
        if (r.error) { view.push([r.port, "-", "-", "-", "-", "-", "-", "-", "-"]); continue; }
        view.push([r.port, String(r.fns), String(r.recorded), r.diff, r.speedup, typeof r.gate === "string" ? r.gate.replace(/\x1b\[\d+m/g, "") : String(r.gate), r.enabled ? "yes" : "no", r.canary, String(r.streak)]);
      }
      console.log(table(view, { header: true }));
    }
  }
  return { ports: rows, counters: state.counters };
}
