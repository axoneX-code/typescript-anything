#!/usr/bin/env node
/** typescript-anything v2 — rewrite any app's logic in TypeScript, one verified unit at a time. */

import { VERSION } from "./util.js";
import { parseArgsLegacy, str, num, bool, list, helpText, COMMANDS } from "./cli.js";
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
import { cmdMcpServer } from "./mcp.js";
import { cmdFuzz, generatorIndex } from "./fuzzcore.js";
import { cmdScan } from "./scan.js";
import { cmdVerify, cmdSwitches } from "./verify.js";
import { cmdEvidenceAdd, cmdEvidenceList, cmdUnknownsAdd, cmdUnknownsList, cmdUnknownsResolve, cmdEvidenceVerify } from "./evidence.js";
import { cmdCasesList, cmdCasesStats, cmdCasesDedupe, cmdCasesMerge } from "./casescmd.js";
import { cmdGo } from "./pipeline.js";
import { cmdBuild } from "./build.js";
import { cmdAppFrontDoor, cmdAppWire, cmdAppLift, cmdAppHarness } from "./appmode.js";
import { cmdShadow } from "./shadow.js";
import { cmdPackage } from "./packager.js";
import { cmdWatch } from "./watcher.js";
import { cmdInit } from "./init.js";
import { cmdSelftest } from "./selftest.js";
import { featureIndex, featuresMarkdown, mcpFeatureCount } from "./featureindex.js";
import { completions, manPage } from "./completions.js";
import { loadConfigLegacy, saveConfig, configKeys, DEFAULTS } from "./config.js";
import { readAudit, verifyAudit, readState } from "./stateaudit.js";
import * as fs from "node:fs";
import * as path from "node:path";

const BOOL_FLAGS = new Set(["json", "force", "fuzz", "merge", "apply", "errors", "all", "md", "tap", "quiet", "verify", "all-formats", "typecheck", "keys", "no-fuzz"]);
const LIST_FLAGS = new Set(["categories", "exclude", "functions", "sources", "format", "only", "skip", "include", "loc", "statement", "limit"]);
const VALUE_FLAGS = new Set(["id", "module", "count", "adopt", "lang", "bench", "seed", "iterations", "actual", "budget", "pct", "out", "top", "cpu-prof", "limit", "fn", "shell", "command", "debounce", "float-tolerance", "output", "set", "get", "t", "port", "stop-on", "category", "confidence", "authority", "kind", "question", "why"]);

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const [cmd, ...rest] = argv;

  if (!cmd || cmd === "help" || cmd === "--help" || cmd === "-h") {
    console.log(helpText(VERSION));
    return;
  }
  if (cmd === "--version" || cmd === "version") {
    console.log(VERSION);
    return;
  }

  const parsed = parseArgsLegacy(rest, BOOL_FLAGS, LIST_FLAGS, VALUE_FLAGS);
  const json = bool(parsed.flags, "json");
  const positionals = parsed.positionals;
  const p0 = positionals[0];

  try {
    switch (cmd) {
      case "init":
        cmdInit({ force: bool(parsed.flags, "force"), json });
        return;
      case "analyze": {
        const target = p0 ?? ".";
        cmdAnalyze({ path: target, json });
        return;
      }
      case "scan": {
        const target = p0 ?? ".";
        cmdScan({ path: target, cpuProf: str(parsed.flags, "cpu-prof"), top: num(parsed.flags, "top"), json });
        return;
      }
      case "bridge": {
        const id = str(parsed.flags, "id") ?? p0;
        const module = str(parsed.flags, "module");
        if (!id || !module) throw new Error("bridge needs --id <name> --module <file>");
        cmdBridge({ id, module, functions: list(parsed.flags, "functions"), json });
        return;
      }
      case "record": {
        const port = p0;
        if (!port) throw new Error("record needs a port id");
        cmdRecord({
          port,
          count: num(parsed.flags, "count"),
          module: str(parsed.flags, "module"),
          adopt: str(parsed.flags, "adopt"),
          lang: str(parsed.flags, "lang"),
          bench: str(parsed.flags, "bench"),
          sources: list(parsed.flags, "sources"),
          fuzz: bool(parsed.flags, "fuzz") || undefined,
          json,
        });
        return;
      }
      case "fuzz": {
        const port = p0;
        if (!port) throw new Error("fuzz needs a port id");
        cmdFuzz({
          port,
          iterations: num(parsed.flags, "iterations"),
          seed: num(parsed.flags, "seed"),
          categories: list(parsed.flags, "categories"),
          exclude: list(parsed.flags, "exclude"),
          merge: bool(parsed.flags, "merge"),
          module: str(parsed.flags, "module"),
          json,
        });
        return;
      }
      case "build": {
        const port = p0;
        if (!port) throw new Error("build needs a port id");
        cmdBuild({ port, typecheck: bool(parsed.flags, "typecheck"), json });
        return;
      }
      case "diff": {
        const port = p0;
        if (!port) throw new Error("diff needs a port id");
        cmdDiff({
          port,
          floatTolerance: num(parsed.flags, "float-tolerance"),
          ignoreKeyOrder: bool(parsed.flags, "ignore-key-order"),
          actual: str(parsed.flags, "actual"),
          json,
        });
        return;
      }
      case "bench": {
        const port = p0;
        if (!port) throw new Error("bench needs a port id");
        cmdBench({ port, budget: num(parsed.flags, "budget"), json });
        return;
      }
      case "gate": {
        const port = p0;
        if (!port) throw new Error("gate needs a port id");
        await cmdGate({ port, only: list(parsed.flags, "only"), skip: list(parsed.flags, "skip"), json });
        return;
      }
      case "verify": {
        await cmdVerify({ port: p0, json });
        return;
      }
      case "go": {
        const port = p0;
        if (!port) throw new Error("go needs a port id");
        await cmdGo({ port, stopOn: str(parsed.flags, "stop-on"), skip: list(parsed.flags, "skip"), json });
        return;
      }
      case "enable": {
        const port = p0;
        if (!port) throw new Error("enable needs a port id");
        cmdEnable({ port, force: bool(parsed.flags, "force"), pct: num(parsed.flags, "pct"), json });
        return;
      }
      case "disable": {
        const port = p0;
        if (!port) throw new Error("disable needs a port id");
        cmdDisable({ port, json });
        return;
      }
      case "canary": {
        const port = p0;
        const pct = num(parsed.flags, "pct");
        if (!port || !pct) throw new Error("canary needs a port id and --pct N");
        cmdCanary({ port, pct, json });
        return;
      }
      case "switches":
        cmdSwitches({ json });
        return;
      case "app": {
        const sub = p0;
        const restPorts = positionals.slice(1);
        switch (sub) {
          case "front-door":
            await cmdAppFrontDoor({ ports: restPorts.length ? restPorts : undefined, out: str(parsed.flags, "out"), json });
            return;
          case "wire":
            cmdAppWire({ ports: restPorts.length ? restPorts : undefined, json });
            return;
          case "lift":
            cmdAppLift({ json });
            return;
          case "record":
          case "replay":
            cmdAppHarness({ mode: sub, ports: restPorts.length ? restPorts : undefined, json });
            return;
          default:
            throw new Error("app needs a subcommand: record | replay | front-door | wire | lift");
        }
      }
      case "shadow": {
        const port = p0;
        if (!port) throw new Error("shadow needs a port id");
        cmdShadow({ port, out: str(parsed.flags, "out"), json });
        return;
      }
      case "status":
        cmdStatus({ json });
        return;
      case "cases": {
        const sub = p0;
        const port = positionals[1];
        if (!port) throw new Error("cases needs: <op> <port>");
        switch (sub) {
          case "list":
            cmdCasesList({ port, fn: str(parsed.flags, "fn"), limit: num(parsed.flags, "limit"), errors: bool(parsed.flags, "errors"), json });
            return;
          case "stats":
            cmdCasesStats({ port, json });
            return;
          case "dedupe":
            cmdCasesDedupe({ port, apply: bool(parsed.flags, "apply"), json });
            return;
          case "merge": {
            const other = positionals[2];
            if (!other) throw new Error("cases merge needs: merge <port> <other.jsonl>");
            cmdCasesMerge({ port, other, apply: bool(parsed.flags, "apply"), json });
            return;
          }
          default:
            throw new Error("cases needs a subcommand: list | stats | dedupe | merge");
        }
      }
      case "evidence": {
        const sub = p0;
        switch (sub) {
          case "add": {
            const port = positionals[1];
            if (!port) throw new Error("evidence add needs a port id");
            cmdEvidenceAdd({
              port,
              statement: str(parsed.flags, "statement") ?? "",
              confidence: str(parsed.flags, "confidence"),
              authority: str(parsed.flags, "authority"),
              kind: str(parsed.flags, "kind"),
              locations: list(parsed.flags, "loc"),
              limitations: list(parsed.flags, "limit"),
              json,
            });
            return;
          }
          case "list":
            cmdEvidenceList({ port: positionals[1], json });
            return;
          case "verify":
            cmdEvidenceVerify({ json });
            return;
          case "unknowns": {
            const usub = positionals[1];
            if (usub === "add") {
              const port = positionals[2];
              if (!port) throw new Error("unknowns add needs a port id");
              cmdUnknownsAdd({ port, question: str(parsed.flags, "question") ?? "", why: str(parsed.flags, "why"), json });
              return;
            }
            if (usub === "resolve") {
              const id = positionals[2];
              if (!id) throw new Error("unknowns resolve needs an id");
              cmdUnknownsResolve({ id, json });
              return;
            }
            cmdUnknownsList({ json });
            return;
          }
          default:
            throw new Error("evidence needs a subcommand: add | list | unknowns | verify");
        }
      }
      case "audit": {
        const doVerify = bool(parsed.flags, "verify");
        const limit = num(parsed.flags, "limit") ?? 20;
        if (doVerify) {
          const v = verifyAudit(process.cwd());
          if (v.ok) console.log(`audit: chain intact (${v.events} events)`);
          else {
            console.log(`audit: BROKEN — ${v.problem}`);
            process.exitCode = 1;
          }
          return;
        }
        const rows = readAudit(process.cwd(), limit);
        if (json) {
          console.log(JSON.stringify({ events: rows }, null, 2));
          return;
        }
        console.log(`audit: ${rows.length} most recent events (hash-chained):`);
        for (const r of rows) {
          console.log(`  ${r.ts}  ${(r.action ?? "").padEnd(16)} ${(r.target ?? "").padEnd(14)} ${r.detail ?? ""}`);
        }
        return;
      }
      case "report": {
        cmdReport({ port: p0, format: list(parsed.flags, "format"), out: str(parsed.flags, "out"), all: bool(parsed.flags, "all-formats"), json });
        return;
      }
      case "doctor":
        await cmdDoctor({ only: list(parsed.flags, "only"), json });
        return;
      case "package": {
        // --verify takes the tarball path (it is ALSO a bool for `audit --verify`);
        // when parsed as a bool, fall back to the first .tar.gz positional.
        const verifyFlag = parsed.flags.verify === true ? positionals.find((p) => p.endsWith(".tar.gz")) : str(parsed.flags, "verify");
        cmdPackage({ output: str(parsed.flags, "output"), include: list(parsed.flags, "include"), verify: verifyFlag, json });
        return;
      }
      case "watch": {
        await cmdWatch({ port: p0, command: str(parsed.flags, "command"), debounce: num(parsed.flags, "debounce"), json });
        return;
      }
      case "selftest":
        await cmdSelftest({ tap: bool(parsed.flags, "tap"), quiet: bool(parsed.flags, "quiet"), filter: str(parsed.flags, "t"), json });
        return;
      case "features": {
        const idx = featureIndex();
        const category = str(parsed.flags, "category");
        const total = idx.count + mcpFeatureCount();
        if (bool(parsed.flags, "md")) {
          const out = featuresMarkdown();
          const target = path.join(process.cwd(), "FEATURES.md");
          fs.writeFileSync(target, out);
          console.log(`features: wrote FEATURES.md (${total} features)`);
          return;
        }
        if (json) {
          const view = category ? idx.features.filter((x) => x.category === category) : idx.features;
          console.log(JSON.stringify({ count: idx.count, mcp: mcpFeatureCount(), total, categories: idx.categories, features: view }, null, 2));
          return;
        }
        console.log(`features: ${total} total (${idx.count} registry+static + ${mcpFeatureCount()} MCP tools) — machine-counted from code`);
        for (const c of idx.categories) {
          console.log(`  ${c.name.padEnd(12)} ${String(c.count).padStart(3)}`);
        }
        console.log(`  mcp         ${String(mcpFeatureCount()).padStart(3)}`);
        console.log(`  (tsa features --category fuzz --json for the list; tsa features --md to write FEATURES.md)`);
        return;
      }
      case "generators": {
        const gens = generatorIndex();
        const category = str(parsed.flags, "category");
        const view = category ? gens.filter((g) => g.category === category) : gens;
        if (json) {
          console.log(JSON.stringify({ count: view.length, generators: view }, null, 2));
          return;
        }
        console.log(`generators: ${view.length}/${gens.length} adversarial generators`);
        for (const g of view) console.log(`  ${g.id.padEnd(22)} ${g.trap}`);
        return;
      }
      case "gates": {
        const rules = (require("./gaterules") as typeof import("./gaterules.js")).GATE_RULES;
        const category = str(parsed.flags, "category");
        const view = category ? rules.filter((r) => r.category === category) : rules;
        if (json) {
          console.log(JSON.stringify({ count: view.length, rules: view.map((r) => ({ id: r.id, severity: r.severity, category: r.category, docs: r.docs })) }, null, 2));
          return;
        }
        console.log(`gates: ${view.length}/${rules.length} rules`);
        for (const r of view) console.log(`  ${r.id.padEnd(24)} [${r.severity}] ${r.docs}`);
        return;
      }
      case "config": {
        if (bool(parsed.flags, "keys")) {
          const keys = configKeys();
          if (json) console.log(JSON.stringify({ keys }, null, 2));
          else console.log(keys.map((k) => `${k} = ${JSON.stringify((DEFAULTS as any)[k])}`).join("\n"));
          return;
        }
        const setPairs = list(parsed.flags, "set");
        if (setPairs && setPairs.length > 0) {
          const values: Record<string, unknown> = {};
          for (const pair of setPairs) {
            const eq = pair.indexOf("=");
            if (eq === -1) throw new Error(`--set expects key=value (got ${pair})`);
            const key = pair.slice(0, eq);
            const raw = pair.slice(eq + 1);
            const n = Number(raw);
            values[key] = raw === "true" ? true : raw === "false" ? false : !Number.isNaN(n) && raw.trim() !== "" ? n : raw;
          }
          const file = saveConfig(process.cwd(), values);
          if (json) console.log(JSON.stringify({ file, values }, null, 2));
          else console.log(`config: saved ${path.relative(process.cwd(), file)}`);
          return;
        }
        const getKey = str(parsed.flags, "get");
        if (getKey) {
          const v = loadConfigLegacy(process.cwd()).accessor.get<unknown>(getKey, undefined);
          console.log(JSON.stringify(v));
          return;
        }
        const cfg = loadConfigLegacy(process.cwd());
        if (json) console.log(JSON.stringify({ file: cfg.file, values: cfg.values }, null, 2));
        else console.log(`config: ${cfg.file ?? "no config.json — defaults + env in use"} (${configKeys().length} tunable keys; tsa config --keys)`);
        return;
      }
      case "completions": {
        const shell = (str(parsed.flags, "shell") ?? "bash") as "bash" | "zsh" | "fish";
        console.log(completions(shell));
        return;
      }
      case "man":
        console.log(manPage());
        return;
      case "mcp":
        cmdMcpServer();
        return;
      case "task": {
        const port = p0;
        if (!port) throw new Error("task needs a port id");
        const { resolvePortDir } = require("./util") as typeof import("./util.js");
        const f = path.join(resolvePortDir(port), "TASK.md");
        if (!fs.existsSync(f)) throw new Error(`no TASK.md at ${f}`);
        process.stdout.write(fs.readFileSync(f, "utf8"));
        return;
      }
      case "clean": {
        const cwd = process.cwd();
        const all = bool(parsed.flags, "all");
        const removed: string[] = [];
        const candidates = all
          ? [".tsa/report", ".tsa/cache", ".tsa/package"]
          : [".tsa/cache"];
        for (const dir of candidates) {
          const abs = path.join(cwd, dir);
          if (fs.existsSync(abs)) {
            fs.rmSync(abs, { recursive: true });
            removed.push(dir);
          }
        }
        if (json) console.log(JSON.stringify({ removed }));
        else console.log(`clean: removed ${removed.join(", ") || "nothing"}`);
        return;
      }
      case "state": {
        const state = readState(process.cwd());
        console.log(JSON.stringify(state, null, 2));
        return;
      }
      case "mcp-smoke": {
        // internal: one-shot initialize+tools/list handshake check
        const out = (await import("./mcp.js")).MCP_TOOLS;
        console.log(JSON.stringify({ tools: out.length }));
        return;
      }
      default:
        throw new Error(`unknown command: ${cmd} (try 'help'; ${COMMANDS.length} commands available)`);
    }
  } catch (e: any) {
    console.error(`error: ${e?.message ?? e}`);
    process.exit(2);
  }
}

main();
