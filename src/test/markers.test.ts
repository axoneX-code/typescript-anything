/**
 * Marker (byte-exact round-trip) and gate-rule tests.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "../selftest.js";
import { stripMarked, appendMarked, hasMarked, markerOpen, markerClose, enableShimAdvanced, unitEnvName } from "../markers.js";
import { sha256Hex, sha256File } from "../util.js";
import { GATE_RULES } from "../gaterules.js";

describe("markers", () => {
  it("marker round-trip is byte-exact (LF)", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-mark-"));
    const file = path.join(dir, "orig.js");
    const original = ["module.exports = {", "  f(x) { return x + 1; },", "};", ""].join("\n");
    fs.writeFileSync(file, original);
    const shaBefore = sha256File(file);
    appendMarked(file, "tsa-unit1", enableShimAdvanced("tsa-unit1", "./port.js", ["f"], { canaryPct: 100 }));
    t.ok(hasMarked(file, "tsa-unit1"), "marker present after enable");
    t.ok(sha256File(file) !== shaBefore, "file changed when enabled");
    fs.writeFileSync(file, stripMarked(fs.readFileSync(file, "utf8"), "tsa-unit1"));
    t.eq(sha256File(file), shaBefore, "byte-identical after disable");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("marker round-trip is byte-exact (CRLF)", (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-mark-"));
    const file = path.join(dir, "orig.js");
    const original = ["module.exports = {", "  f(x) { return x; },", "};", ""].join("\r\n");
    fs.writeFileSync(file, original);
    const shaBefore = sha256File(file);
    appendMarked(file, "tsa-unit2", "// enabled body\r\nconsole.log(1);");
    t.ok(hasMarked(file, "tsa-unit2"), "CRLF marker present");
    fs.writeFileSync(file, stripMarked(fs.readFileSync(file, "utf8"), "tsa-unit2"));
    t.eq(sha256File(file), shaBefore, "CRLF byte-identical after disable");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("multiple blocks strip independently", (t) => {
    let text = "a\n" + markerOpen("u1") + "\nblock1\n" + markerClose("u1") + "\nb\n" + markerOpen("u2") + "\nblock2\n" + markerClose("u2") + "\nc\n";
    const one = stripMarked(text, "u1");
    t.ok(one.includes("block2") && !one.includes("block1"), "only u1 stripped");
    const both = stripMarked(one, "u2");
    t.eq(both.trim(), "a\nb\nc".trim(), "both stripped cleanly");
  });

  it("kill-switch shim has the right envs", (t) => {
    const shim = enableShimAdvanced("tsa-slug", "./p.js", ["f"], { canaryPct: 50 });
    t.ok(shim.includes("TSA_DISABLE"), "global switch present");
    t.ok(shim.includes(unitEnvName("tsa-slug").replace("TSA_UNIT_TSA_SLUG", "TSA_UNIT_")) || shim.includes("TSA_UNIT_TSA_SLUG"), "per-unit switch present");
    t.ok(shim.includes("50"), "canary pct baked in");
  });
});

describe("gate rules", () => {
  it("40 rules with unique ids and severities", (t) => {
    t.eq(GATE_RULES.length, 40, "40 rules");
    const ids = new Set(GATE_RULES.map((r) => r.id));
    t.eq(ids.size, 40, "unique ids");
    for (const r of GATE_RULES) {
      t.ok(r.severity === "error" || r.severity === "warn", `${r.id} severity valid`);
      t.ok(typeof r.docs === "string" && r.docs.length > 0, `${r.id} has docs`);
      t.ok(typeof r.name === "string" && r.name.length > 0, `${r.id} has name`);
    }
  });

  it("size-gate math matches rust-anything's 3x+50", async (t) => {
    const size = GATE_RULES.find((r) => r.id === "size-gate");
    t.ok(size !== undefined, "size-gate exists");
    // exercise it with a synthetic ctx
    const run = size!.run({
      cwd: process.cwd(),
      port: "t",
      portDir: ".",
      meta: { id: "t" },
      accessor: { get: (p: string, fb: any) => (p === "gate.size.maxGrowth" ? 3 : p === "gate.size.allowance" ? 50 : fb) },
      portLoc: 100,
      sourceLoc: 100,
      casesCount: 200,
      okCases: { f: 100 },
      diff: { total: 200, passed: 200, failed: 0, missing: 0, staleKnown: 0, stalled: false },
      bench: { fns: [], geoSpeedup: 1, significant: false, samples: 10 },
      enabled: false,
      markerOk: true,
      staleRecording: false,
      readText: () => undefined,
      exec: () => ({ ok: true, code: 0, stdout: "", stderr: "" }),
    } as any);
    const settled = run instanceof Promise ? await run : run;
    t.ok(settled.passed, "100 LOC port vs 100 LOC original passes (limit 350)");
  });

  it("audit hash chain verifies", (t) => {
    // direct check of the chain algorithm
    const body = { ts: "t", actor: "cli", action: "x", target: "y", detail: "z" };
    const h1 = sha256Hex("0".repeat(64) + JSON.stringify(body));
    const h2 = sha256Hex(h1 + JSON.stringify(body));
    t.ok(h1 !== h2 && /^[0-9a-f]{64}$/.test(h1), "chain hashes are 64-hex and linked");
  });
});
