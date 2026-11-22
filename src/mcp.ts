/**
 * mcp.ts — hand-implemented JSON-RPC 2.0 over stdio (newline-delimited), in
 * the spirit of rust-anything's src/mcp.rs (no SDK, one writer owning
 * stdout, every tools/call answered in order). v2 exposes 24 tools
 * mirroring the CLI surface.
 */

import * as readline from "node:readline";
import { VERSION } from "./util.js";
import { cmdAnalyze } from "./analyze.js";
import { cmdBridge } from "./scaffold.js";
import { cmdRecord } from "./record.js";
import { cmdDiff } from "./diff.js";
import { cmdBench } from "./bench.js";
import { cmdGate } from "./gate.js";
import { cmdEnable, cmdDisable, cmdCanary } from "./enable.js";
import { cmdReport } from "./report.js";
import { cmdStatus } from "./status.js";
import { cmdDoctor } from "./doctor.js";
import { cmdFuzz, generatorIndex } from "./fuzzcore.js";
import { cmdScan } from "./scan.js";
import { cmdVerify, cmdSwitches } from "./verify.js";
import { cmdCasesList, cmdCasesStats } from "./casescmd.js";
import { cmdEvidenceAdd, cmdEvidenceList, cmdUnknownsList, cmdEvidenceVerify } from "./evidence.js";
import { readAudit, verifyAudit } from "./stateaudit.js";
import { featureIndex } from "./featureindex.js";
import { runGates } from "./gatecore.js";
import { cmdGo } from "./pipeline.js";
import { cmdAppFrontDoor, cmdAppWire } from "./appmode.js";
import { cmdPackage } from "./packager.js";

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: any;
  fn: (args: any) => any;
}

export const MCP_TOOLS: ToolDef[] = [
  { name: "tsa_analyze", title: "Analyze a JS/TS codebase for portable units", description: "Static scan of a file or directory for exported function units (names, files, LOC, loops, complexity).", inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] }, fn: (a) => cmdAnalyze({ path: a.path, json: true }) },
  { name: "tsa_scan", title: "Find hotspots", description: "Hotspot discovery (static score or --cpu-prof ingestion).", inputSchema: { type: "object", properties: { path: { type: "string" }, cpuProf: { type: "string" }, top: { type: "number" } }, required: ["path"] }, fn: (a) => cmdScan({ path: a.path, cpuProf: a.cpuProf, top: a.top, json: true }) },
  { name: "tsa_bridge", title: "Scaffold a TypeScript port", description: "Create .tsa/ports/<id> with port.ts stubs, TASK.md and meta from the original module.", inputSchema: { type: "object", properties: { id: { type: "string" }, module: { type: "string" }, functions: { type: "array", items: { type: "string" } } }, required: ["id", "module"] }, fn: (a) => cmdBridge({ id: a.id, module: a.module, functions: a.functions, json: true }) },
  { name: "tsa_record", title: "Record the original's behavior", description: "Generate trap-laden inputs (probe-shaped + 60 adversarial fuzz generators), run the original, write cases.jsonl + fingerprint + timings. Or adopt a foreign recording.", inputSchema: { type: "object", properties: { port: { type: "string" }, count: { type: "number" }, module: { type: "string" }, adopt: { type: "string" }, lang: { type: "string" }, bench: { type: "string" }, fuzz: { type: "boolean" } }, required: ["port"] }, fn: (a) => cmdRecord({ port: a.port, count: a.count, module: a.module, adopt: a.adopt, lang: a.lang, bench: a.bench, fuzz: a.fuzz, json: true }) },
  { name: "tsa_fuzz", title: "Adversarial corpus generation", description: "60 generators (astral plane, lone surrogates, bigint edges, DST dates, sparse holes, getter traps, regex shapes...). --merge captures expectations into cases.jsonl.", inputSchema: { type: "object", properties: { port: { type: "string" }, iterations: { type: "number" }, seed: { type: "number" }, categories: { type: "array", items: { type: "string" } }, merge: { type: "boolean" }, module: { type: "string" } }, required: ["port"] }, fn: (a) => cmdFuzz({ port: a.port, iterations: a.iterations, seed: a.seed, categories: a.categories, merge: a.merge, module: a.module, json: true }) },
  { name: "tsa_diff", title: "Replay recorded cases against the port", description: "Prove the port matches the original on every recorded case (byte-exact, float-only tolerance, known-diffs ledger, anti-stall). actual= verifies an external replay of ANY language.", inputSchema: { type: "object", properties: { port: { type: "string" }, floatTolerance: { type: "number" }, ignoreKeyOrder: { type: "boolean" }, actual: { type: "string" } }, required: ["port"] }, fn: (a) => cmdDiff({ port: a.port, floatTolerance: a.floatTolerance, ignoreKeyOrder: a.ignoreKeyOrder, actual: a.actual, json: true }) },
  { name: "tsa_bench", title: "Benchmark the port against the original", description: "Percentiles, Welch t-test, geomean speedup, regression verdict.", inputSchema: { type: "object", properties: { port: { type: "string" }, budget: { type: "number" } }, required: ["port"] }, fn: (a) => cmdBench({ port: a.port, budget: a.budget, json: true }) },
  { name: "tsa_gate", title: "Run the 40-rule definition of done", description: "Compile, API, cases, behavior, hygiene, size, complexity, security, integrity, evidence gates.", inputSchema: { type: "object", properties: { port: { type: "string" }, only: { type: "array", items: { type: "string" } }, skip: { type: "array", items: { type: "string" } } }, required: ["port"] }, fn: (a) => cmdGate({ port: a.port, only: a.only, skip: a.skip, json: true }) },
  { name: "tsa_enable", title: "Swap the verified port in", description: "Marker-block swap in the original file; honors TSA_DISABLE / TSA_UNIT_<ID>; canary via pct. Refuses unverified ports unless force.", inputSchema: { type: "object", properties: { port: { type: "string" }, force: { type: "boolean" }, pct: { type: "number" } }, required: ["port"] }, fn: (a) => cmdEnable({ port: a.port, force: a.force, pct: a.pct, json: true }) },
  { name: "tsa_disable", title: "Restore the original byte-for-byte", description: "Strips the marker block; sha256-verified restore.", inputSchema: { type: "object", properties: { port: { type: "string" } }, required: ["port"] }, fn: (a) => cmdDisable({ port: a.port, json: true }) },
  { name: "tsa_canary", title: "Adjust rollout percentage", description: "Re-bakes the marker block with a new canary pct (id+pid hash routing).", inputSchema: { type: "object", properties: { port: { type: "string" }, pct: { type: "number" } }, required: ["port", "pct"] }, fn: (a) => cmdCanary({ port: a.port, pct: a.pct, json: true }) },
  { name: "tsa_verify", title: "Re-verify enabled units", description: "Post-enable sentry: fresh replay + marker presence; auto-disable on failure.", inputSchema: { type: "object", properties: { port: { type: "string" } } }, fn: (a) => cmdVerify({ port: a.port, json: true }) },
  { name: "tsa_switches", title: "Kill-switch board", description: "Every unit's env switch + canary state, plus the global TSA_DISABLE.", inputSchema: { type: "object", properties: {} }, fn: () => cmdSwitches({ json: true }) },
  { name: "tsa_report", title: "Render verification reports", description: "13 formats: term/text/json/jsonl/markdown/html/sarif/junit/csv/mermaid/dot/speedscope/chrome-trace.", inputSchema: { type: "object", properties: { port: { type: "string" }, format: { type: "array", items: { type: "string" } } }, required: ["port"] }, fn: (a) => cmdReport({ port: a.port, format: a.format, json: true }) },
  { name: "tsa_status", title: "List all ports", description: "Ports with recorded counts, diff status, speedup, gate, enabled state, canary.", inputSchema: { type: "object", properties: {} }, fn: () => cmdStatus({ json: true }) },
  { name: "tsa_doctor", title: "Check the environment", description: "25 checks: runtime, toolchain, workspace, integrity (audit chain, markers), docs.", inputSchema: { type: "object", properties: { only: { type: "array", items: { type: "string" } } } }, fn: (a) => cmdDoctor({ only: a.only, json: true }) },
  { name: "tsa_cases", title: "Inspect the recorded corpus", description: "list/stats over cases.jsonl (per-fn ok/error counts, duplicates).", inputSchema: { type: "object", properties: { port: { type: "string" }, op: { type: "string", enum: ["list", "stats"] } }, required: ["port"] }, fn: (a) => (a.op === "list" ? cmdCasesList({ port: a.port, json: true }) : cmdCasesStats({ port: a.port, json: true })) },
  { name: "tsa_evidence_add", title: "Record evidence", description: "rea-style record: statement + confidence (observed/derived/inferred) + authority + locations + limitations.", inputSchema: { type: "object", properties: { port: { type: "string" }, statement: { type: "string" }, confidence: { type: "string" }, authority: { type: "string" }, locations: { type: "array", items: { type: "string" } } }, required: ["port", "statement"] }, fn: (a) => cmdEvidenceAdd({ port: a.port, statement: a.statement, confidence: a.confidence, authority: a.authority, locations: a.locations, json: true }) },
  { name: "tsa_evidence_list", title: "List evidence", description: "All evidence records across ports.", inputSchema: { type: "object", properties: { port: { type: "string" } } }, fn: (a) => cmdEvidenceList({ port: a.port, json: true }) },
  { name: "tsa_unknowns", title: "List open unknowns", description: "The unknowns ledger (open questions that block certainty).", inputSchema: { type: "object", properties: {} }, fn: () => cmdUnknownsList({ json: true }) },
  { name: "tsa_audit", title: "Audit trail", description: "Hash-chained action history; --verify recomputes the chain.", inputSchema: { type: "object", properties: { limit: { type: "number" }, verify: { type: "boolean" } } }, fn: (a) => (a.verify ? verifyAudit(process.cwd()) : { events: readAudit(process.cwd(), a.limit ?? 20) }) },
  { name: "tsa_features", title: "Machine-counted feature index", description: "Counts features from the live registries (fuzz/gates/renderers/doctor/codecs + static capabilities).", inputSchema: { type: "object", properties: {} }, fn: () => { const idx = featureIndex(); return { count: idx.count, mcp: MCP_TOOLS.length, total: idx.count + MCP_TOOLS.length, categories: idx.categories }; } },
  { name: "tsa_go", title: "Run the full pipeline", description: "build -> diff -> bench -> gate -> report with stage timings; stops on failure.", inputSchema: { type: "object", properties: { port: { type: "string" }, stopOn: { type: "string" } }, required: ["port"] }, fn: (a) => cmdGo({ port: a.port, stopOn: a.stopOn, json: true }) },
  { name: "tsa_app_front_door", title: "Whole-app front door", description: "Generate .tsa/app/front-door.js routing every unit through port-vs-original with kill switches + lift accounting.", inputSchema: { type: "object", properties: {} }, fn: () => cmdAppFrontDoor({ json: true }) },
  { name: "tsa_package", title: "Package info", description: "Tarball + sha256 manifest of the workspace.", inputSchema: { type: "object", properties: {} }, fn: () => cmdPackage({ json: true }) },
  { name: "tsa_gate_rules", title: "List gate rules", description: "The 40 rules with severity and docs.", inputSchema: { type: "object", properties: {} }, fn: () => { const r = require("./gaterules") as typeof import("./gaterules.js"); return r.GATE_RULES.map((x) => ({ id: x.id, severity: x.severity, docs: x.docs })); } },
  { name: "tsa_generators", title: "List fuzz generators", description: "The 60 adversarial generators with their traps.", inputSchema: { type: "object", properties: {} }, fn: () => generatorIndex() },
  { name: "tsa_evidence_verify", title: "Verify evidence schemas", description: "Schema check over all evidence + unknowns records.", inputSchema: { type: "object", properties: {} }, fn: () => cmdEvidenceVerify({ json: true }) },
  { name: "tsa_run_gates", title: "Run gates programmatically", description: "Same as tsa_gate but returns the raw run structure.", inputSchema: { type: "object", properties: { port: { type: "string" } }, required: ["port"] }, fn: (a) => runGates(process.cwd(), a.port) },
];

const INSTRUCTIONS =
  "typescript-anything rewrites an app's logic in TypeScript, one verified unit at a time: record the original's real behavior, write port.ts following the returned TASK.md, replay every recorded case, and only then swap the port in. Loop: tsa_analyze -> tsa_bridge -> tsa_record -> write port.ts -> tsa_diff (repeat until it passes) -> tsa_bench -> tsa_gate -> tsa_enable -> tsa_verify. Kill switches: TSA_DISABLE=1 global, TSA_UNIT_<ID>=1 per unit; tsa_disable restores byte-for-byte.";

export function cmdMcpServer(): void {
  const rl = readline.createInterface({ input: process.stdin });
  const write = (obj: any) => {
    process.stdout.write(JSON.stringify(obj) + "\n");
  };

  rl.on("line", (line) => {
    const t = line.trim();
    if (!t) return;
    let msg: any;
    try {
      msg = JSON.parse(t);
    } catch {
      write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    const id = msg.id ?? null;
    if (msg.method === undefined) {
      if (id !== null) write({ jsonrpc: "2.0", id, error: { code: -32600, message: "invalid request" } });
      return;
    }
    switch (msg.method) {
      case "initialize":
        write({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "typescript-anything", version: VERSION },
            instructions: INSTRUCTIONS,
          },
        });
        return;
      case "ping":
        write({ jsonrpc: "2.0", id, result: {} });
        return;
      case "notifications/initialized":
      case "notifications/cancelled":
        return; // no reply to notifications
      case "tools/list":
        write({
          jsonrpc: "2.0",
          id,
          result: {
            tools: MCP_TOOLS.map((tool) => ({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              inputSchema: tool.inputSchema,
            })),
          },
        });
        return;
      case "tools/call": {
        const name = msg.params?.name;
        const args = msg.params?.arguments ?? {};
        const tool = MCP_TOOLS.find((x) => x.name === name);
        if (!tool) {
          write({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: `unknown tool: ${name}` }], isError: true } });
          return;
        }
        Promise.resolve()
          .then(() => tool.fn(args))
          .then((result) => {
            write({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify(result, null, 2).slice(0, 100_000) }],
                structuredContent: result,
                isError: false,
              },
            });
          })
          .catch((e: any) => {
            write({
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: `error: ${e?.message ?? e}` }], isError: true },
            });
          });
        return;
      }
      default:
        if (id !== null) write({ jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${msg.method}` } });
    }
  });
  rl.on("close", () => process.exit(0));
}
