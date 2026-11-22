/**
 * gate: the definition of done for a port (40 rules from gaterules.ts).
 *
 *   tsa gate <id> [--only id,id] [--skip id,id] [--json]
 *
 * error-severity rules must pass to enable; warn rules are advisory. The run
 * is saved to <portDir>/gate.json for reports and the feature index.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, resolvePortDir, writeJsonSync, term } from "./util.js";
import { runGates } from "./gatecore.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit } from "./stateaudit.js";

export async function cmdGate(opts: { port: string; only?: string[]; skip?: string[]; json?: boolean }): Promise<any> {
  const cwd = process.cwd();
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const run = await runGates(cwd, opts.port, { only: opts.only, skip: opts.skip });

  writeJsonSync(path.join(portDir, "gate.json"), run);
  bumpCounter(cwd, "gate");
  updateUnit(cwd, meta.id, { lastGate: { passed: run.passed, at: new Date().toISOString() } });
  audit(cwd, [{ action: "gate", target: meta.id, detail: run.passed ? `PASS (${run.counts.pass}/${run.results.length})` : `FAIL (${run.failed.join(",")})` }]);

  if (!opts.json) {
    console.log(`gate ${meta.id}: ${run.passed ? term.ok("PASS — port is done") : term.err("FAIL")}  ${run.counts.pass} pass, ${run.counts.fail} fail, ${run.counts.warn} warn, ${run.counts.skip} skip (${run.ms}ms)`);
    const grouped = new Map<string, typeof run.results>();
    for (const r of run.results) {
      if (!grouped.has(r.category)) grouped.set(r.category, []);
      grouped.get(r.category)!.push(r);
    }
    for (const [cat, list] of grouped) {
      console.log(`  ${term.bold(cat)}:`);
      for (const r of list) {
        const mark = r.passed ? term.ok("ok  ") : r.severity === "warn" ? term.warn("warn") : term.err("FAIL");
        const bits = [r.id.padEnd(24), r.metric ?? ""].join(" ");
        console.log(`    ${mark} ${bits}`);
        if (!r.passed && r.fix) console.log(`         fix: ${r.fix}`);
      }
    }
  }
  if (!run.passed && !opts.json) process.exitCode = 1;
  return run;
}

export function readGateRun(portDir: string): any | null {
  const f = path.join(portDir, "gate.json");
  if (!fs.existsSync(f)) return null;
  try {
    return JSON.parse(fs.readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

/** Off-rule listing for doctor/status. */
export function gateRuleIds(): string[] {
  // lazy require to avoid a circular import at module load
  const { GATE_RULES } = require("./gaterules") as typeof import("./gaterules.js");
  return GATE_RULES.map((r) => r.id);
}
