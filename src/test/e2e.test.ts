/**
 * End-to-end pipeline test on examples/stringUtils: bridge -> record ->
 * port.ts (typed) -> build -> diff -> bench -> gate -> enable -> disable
 * (byte-exact) -> switches -> audit chain.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "../selftest.js";
import { cmdBridge } from "../scaffold.js";
import { cmdRecord } from "../record.js";
import { cmdBuild } from "../build.js";
import { cmdDiff } from "../diff.js";
import { cmdBench } from "../bench.js";
import { cmdGate } from "../gate.js";
import { cmdEnable, cmdDisable } from "../enable.js";
import { cmdSwitches } from "../verify.js";
import { verifyAudit } from "../stateaudit.js";
import { sha256File } from "../util.js";

function setupTempProject(): { dir: string; target: string; port: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-e2e-"));
  const target = path.join(dir, "target.js");
  const portDir = path.join(dir, ".tsa", "ports", "stringutils");
  const repoRoot = path.resolve(__dirname, "..", "..");
  fs.copyFileSync(path.join(repoRoot, "examples", "stringUtils", "target.js"), target);
  return { dir, target, port: portDir };
}

/** Copy the typed port over the scaffold stub AFTER bridge. */
function installPort(portDir: string): void {
  const repoRoot = path.resolve(__dirname, "..", "..");
  fs.mkdirSync(portDir, { recursive: true });
  fs.copyFileSync(path.join(repoRoot, "examples", "stringUtils", "port.ts"), path.join(portDir, "port.ts"));
}

describe("e2e stringUtils", () => {
  it("full pipeline proves the typed port", async (t) => {
    const prevCwd = process.cwd();
    const { dir, target } = setupTempProject();
    try {
      process.chdir(dir);

      cmdBridge({ id: "stringutils", module: target, json: true });
      installPort(path.join(dir, ".tsa", "ports", "stringutils"));
      const recordOut = cmdRecord({ port: "stringutils", count: 60, module: target, json: true });
      t.ok((recordOut.recorded ?? 0) >= 200, `recorded a corpus (${recordOut.recorded} cases)`);

      cmdBuild({ port: "stringutils", typecheck: false, json: true });
      const diff = cmdDiff({ port: "stringutils", json: true });
      t.ok(diff.total > 0, "cases replayed");
      t.eq(diff.failed, 0, `diff clean (${diff.passed}/${diff.total})`);
      t.eq(diff.missing, 0, "no missing exports");

      const bench = cmdBench({ port: "stringutils", json: true });
      t.ok(Number.isFinite(bench.geometricMeanSpeedup), `bench produced a geomean (${bench.geometricMeanSpeedup?.toFixed(2)}x)`);

      const gate = await cmdGate({ port: "stringutils", json: true });
      t.ok(gate.passed, `gate passes (failed: ${JSON.stringify(gate.failed)})`);
    } finally {
      process.chdir(prevCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enable -> disable is byte-exact and audited", (t) => {
    const prevCwd = process.cwd();
    const { dir, target } = setupTempProject();
    try {
      process.chdir(dir);
      cmdBridge({ id: "stringutils2", module: target, json: true });
      installPort(path.join(dir, ".tsa", "ports", "stringutils2"));
      cmdRecord({ port: "stringutils2", count: 60, module: target, json: true });
      cmdBuild({ port: "stringutils2", json: true });
      const diff = cmdDiff({ port: "stringutils2", json: true });
      t.eq(diff.failed, 0, "diff clean before enable");
      const shaBefore = sha256File(target);
      const enableOut = cmdEnable({ port: "stringutils2", pct: 100, json: true });
      t.eq(enableOut.enabled, "stringutils2", "enabled");
      t.ok(sha256File(target) !== shaBefore, "original file now carries the marker block");
      const switches = cmdSwitches({ json: true });
      t.ok(switches.units.some((u: any) => u.port === "stringutils2" && u.enabled), "switches board lists the unit");
      const disableOut = cmdDisable({ port: "stringutils2", json: true });
      t.ok(disableOut.wasEnabled, "disable found the marker");
      t.ok(disableOut.byteExact, "restore is byte-exact (sha256 verified)");
      t.eq(sha256File(target), shaBefore, "file restored to the exact original bytes");
      const chain = verifyAudit(dir);
      t.ok(chain.ok, `audit chain intact (${chain.events} events)`);
    } finally {
      process.chdir(prevCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unverified port refuses to enable", (t) => {
    const prevCwd = process.cwd();
    const { dir, target } = setupTempProject();
    try {
      process.chdir(dir);
      cmdBridge({ id: "stringutils3", module: target, json: true });
      installPort(path.join(dir, ".tsa", "ports", "stringutils3"));
      // no record/diff on purpose — the port must be unverified
      let refused = false;
      try {
        cmdEnable({ port: "stringutils3", json: true });
      } catch {
        refused = true;
      }
      t.ok(refused, "enable without diff refuses");
    } finally {
      process.chdir(prevCwd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
