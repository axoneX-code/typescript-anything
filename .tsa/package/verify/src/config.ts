/**
 * config.ts — merged configuration with a dotted-path accessor.
 *
 * Layers (later wins): built-in DEFAULTS -> .tsa/config.json -> env TSA_*
 * (e.g. TSA_BENCH_ITERATIONS=1000). Every gate/fuzz/bench knob reads through
 * the accessor, so behavior is tunable per project without code changes.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { tsaRoot, readJson, writeJsonAtomic } from "./util";

export const CONFIG_VERSION = 2;

export const DEFAULTS: Record<string, unknown> = {
  version: CONFIG_VERSION,

  // record
  "record.count": 200,
  "record.timeoutMs": 10000,
  "record.budgetMs": 300,
  "record.determinism": true,
  "record.sources": ["fuzz"],

  // fuzz
  "fuzz.iterations": 40,
  "fuzz.seed": 20261122,
  "fuzz.categories": ["string", "unicode", "number", "bigint", "date", "array", "object", "regex", "misc"],
  "fuzz.exclude": [],
  "fuzz.maxDepth": 64,

  // diff
  "diff.floatTolerance": 0,
  "diff.ignoreKeyOrder": false,
  "diff.stackNormalize": true,
  "diff.errorMessages": "compare" as string,
  "diff.antiFlake": 2,
  "diff.showMismatches": 20,

  // bench
  "bench.budgetMs": 300,
  "bench.warmup": 5,
  "bench.alpha": 0.05,
  "bench.regressionFloor": 0.9,
  "bench.samples": 3,
  "bench.exportProf": false,

  // gates
  "gate.cases-minimum.min": 20,
  "gate.size.maxGrowth": 3,
  "gate.size.allowance": 50,
  "gate.cyclomatic-max.max": 15,
  "gate.fn-length-max.max": 120,
  "gate.nesting-depth-max.max": 6,
  "gate.params-max.max": 7,
  "gate.no-any-abuse.max": 5,
  "gate.no-console.max": 0,
  "gate.bench-no-regress.min": 0.9,
  "gate.evidence-complete.min": 1,
  "gate.forbidden-imports.deny": ["node:fs", "fs", "node:child_process", "child_process", "node:net", "net", "node:dns", "dns", "node:fs/promises"],
  "gate.dep-allowlist.allow": [],
  "gate.off": [],

  // switches / rollout
  "switch.envPrefix": "TSA_UNIT_",
  "switch.globalEnv": "TSA_DISABLE",
  "switch.canaryDefault": 100,
  "switch.autoDisable": true,
  "switch.markerIdPrefix": "tsa-",

  // report
  "report.formats": ["term"],
  "report.out": null,

  // app mode
  "app.frontDoor": ".tsa/app/front-door.js",
  "app.wireMap": ".tsa/app/wire.json",
  "app.liftLog": ".tsa/app/lift.jsonl",

  // evidence
  "evidence.strict": false,
  "evidence.maxOpenUnknowns": 5,

  // pipeline
  "pipeline.stopOn": "gate",
  "pipeline.stages": ["analyze", "bridge", "record", "build", "diff", "bench", "gate", "report"],
  "pipeline.hooks": {},

  // watcher
  "watch.debounceMs": 400,
  "watch.command": "diff",
  "watch.ignore": ["node_modules", ".git", ".tsa/cache"],

  // package
  "package.include": ["src", "examples", "skills", "commands", ".claude-plugin", "README.md", "FEATURES.md", "CHANGELOG.md", "LICENSE", "package.json", "tsconfig.json"],
  "package.output": ".tsa/package/typescript-anything.tar.gz",

  // security
  "security.execTimeoutMs": 120000,
  "security.allowSymlinks": false,

  // analyzer
  "analyze.skip": ["node_modules", ".git", ".tsa", "dist", "target", "__pycache__", ".fast", ".claude-plugin", "skills"],
  "analyze.maxFiles": 5000,
  "analyze.hotFanInMin": 3,
};

function dotGet(obj: Record<string, unknown>, dotted: string): unknown {
  let cur: unknown = obj;
  for (const part of dotted.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export interface ConfigAccessor {
  get<T>(path: string, fallback: T): T;
}

export interface LoadedConfig {
  file: string | null;
  values: Record<string, unknown>;
  accessor: ConfigAccessor;
}

function applyEnv(values: Record<string, unknown>): void {
  const prefix = "TSA_";
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith(prefix) || v === undefined) continue;
    const key = k.slice(prefix.length).toLowerCase().replace(/__/g, ".");
    const num = Number(v);
    values[key] = v === "true" || v === "false" ? v === "true" : !Number.isNaN(num) && v.trim() !== "" ? num : v;
  }
}

export function loadConfig(cwd: string = process.cwd()): LoadedConfig {
  const file = path.join(tsaRoot(cwd), "config.json");
  const values: Record<string, unknown> = {};
  if (fs.existsSync(file)) {
    const parsed = readJson(file);
    if (parsed && typeof parsed === "object") Object.assign(values, parsed);
  }
  applyEnv(values);
  const accessor: ConfigAccessor = {
    get<T>(p: string, fallback: T): T {
      const fromFile = dotGet(values, p);
      if (fromFile !== undefined) return fromFile as T;
      const fromDefaults = dotGet(DEFAULTS, p);
      if (fromDefaults !== undefined) return fromDefaults as T;
      return fallback;
    },
  };
  return { file: fs.existsSync(file) ? file : null, values, accessor };
}

export function saveConfig(cwd: string, values: Record<string, unknown>): string {
  const file = path.join(tsaRoot(cwd), "config.json");
  const merged = Object.assign({}, loadConfig(cwd).values, values);
  merged.version = CONFIG_VERSION;
  writeJsonAtomic(file, merged);
  return file;
}

export function configKeys(): string[] {
  return Object.keys(DEFAULTS).sort();
}
