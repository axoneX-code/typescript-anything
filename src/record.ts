/**
 * record: capture the ORIGINAL's behavior into cases.jsonl.
 *
 *   tsa record <id> [--count 200] [--module <orig.js>] [--fuzz] [--seed N]
 *   tsa record <id> --adopt <cases.jsonl> --lang java [--bench bench.json] [--sources f1,f2]
 *
 * Input sources compose (config record.sources): "probe" (type-directed
 * shaped values), "fuzz" (the 60 adversarial generators), "traps" (curated
 * one-value-at-a-time semantic traps). Live recording runs the record driver
 * against the original module and writes:
 *   cases.jsonl        {"fn","args","ok"} | {"fn","args","error"}
 *   recorded-from.json fingerprint of the original sources (staleness)
 *   bench-orig.json    mean ns/call of the original
 * With determinism enabled, Math.random/Date.now are pinned in the driver so
 * pseudo-random originals record reproducibly. Adopting foreign recordings
 * (Java/Python drivers) validates the same line shape and reuses it.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Meta, readMeta, writeMeta, resolvePortDir, readJsonlSync, readJsonSync, writeJsonl, writeJsonSync, spawnNode } from "./util.js";
import { generateShaped, probeInputs, ProbeType, generateArgs } from "./generate.js";
import { writeRecordedFrom, listSourceFiles } from "./fingerprint.js";
import { buildTaskMd, SampleCall } from "./taskmd.js";
import { generateFuzzRows } from "./fuzzcore.js";
import { encode } from "./codec.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter } from "./stateaudit.js";

export function cmdRecord(opts: { port: string; count?: number; module?: string; adopt?: string; lang?: string; bench?: string; sources?: string[]; json?: boolean; fuzz?: boolean; seed?: number }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const count = opts.count ?? cfg.get("record.count", 200);
  const determinism = opts.seed ?? cfg.get("record.determinism", true) ? cfg.get("fuzz.seed", 20261122) : 0;

  if (opts.adopt) {
    const absCases = path.resolve(opts.adopt);
    const rows = readJsonlSync(absCases);
    for (const r of rows) {
      if (typeof r.fn !== "string" || !Array.isArray(r.args) || (r.ok === undefined && r.error === undefined)) {
        throw new Error(`bad cases line (need fn/args + ok|error): ${JSON.stringify(r).slice(0, 120)}`);
      }
    }
    const casesPath = path.join(portDir, "cases.jsonl");
    fs.copyFileSync(absCases, casesPath);
    meta.lang = opts.lang ?? "java";
    meta.recorded = rows.length;
    meta.recordedAt = new Date().toISOString();
    if (opts.bench && fs.existsSync(opts.bench)) {
      meta.originalBench = readJsonSync(opts.bench);
    }
    const srcFiles = (opts.sources ?? []).map((s) => path.resolve(s)).filter((s) => fs.existsSync(s));
    if (srcFiles.length > 0) {
      writeRecordedFrom(portDir, meta.id, srcFiles, path.dirname(srcFiles[0]));
    }
    writeMeta(portDir, meta);
    fs.writeFileSync(path.join(portDir, "TASK.md"), buildTaskMd(meta, rows.slice(0, 8) as any));
    bumpCounter(cwd, "record");
    audit(cwd, [{ action: "record-adopt", target: meta.id, detail: `${rows.length} cases (${meta.lang})` }]);
    const out = { portDir, adopted: rows.length, lang: meta.lang };
    if (!opts.json) console.log(`record: adopted ${rows.length} cases (${meta.lang}) into ${path.relative(cwd, casesPath)}`);
    return out;
  }

  const modulePath = path.resolve(opts.module ?? meta.module ?? "");
  if (!modulePath || !fs.existsSync(modulePath)) {
    throw new Error(`original module not set; pass --module <path> (or use --adopt for foreign recordings)`);
  }
  meta.module = modulePath;
  if (!meta.functions || meta.functions.length === 0) throw new Error("meta has no functions; re-run bridge");

  const driver = path.join(__dirname, "drivers", "record.js");

  // ---- probe phase: infer accepted argument types per position ----
  const probePath = path.join(portDir, "probe-inputs.jsonl");
  const probeRows: { fn: string; args: any[] }[] = [];
  for (const f of meta.functions) {
    for (const p of probeInputs(f.name, f.arity)) probeRows.push(p);
  }
  writeJsonl(probePath, probeRows);
  const probeOut = path.join(portDir, "probe-out.jsonl");
  const r0 = spawnNode([driver, modulePath, probePath, probeOut, "", "100", String(determinism)]);
  if (!r0.ok) throw new Error(`probe driver failed:\n${r0.stderr}\n${r0.stdout}`);
  const probeResults = readJsonlSync(probeOut);

  const typesByFn = new Map<string, ProbeType[][]>();
  const ALL: ProbeType[] = ["string", "number", "boolean", "array", "object", "null"];
  const BASE_KINDS: (ProbeType | null)[] = ["string", "number", "boolean", null]; // PROBE_BASES order
  for (const f of meta.functions) {
    const fnProbes = probeRows.filter((p) => p.fn === f.name);
    const fnResults = probeResults.filter((p) => p.fn === f.name);
    const types: ProbeType[][] = new Array(f.arity).fill(null).map(() => []);
    const perBase = f.arity * 6;
    for (let i = 0; i < Math.min(fnProbes.length, fnResults.length); i++) {
      if (fnResults[i].ok === undefined) continue; // errors are inconclusive
      const baseIdx = Math.floor(i / perBase);
      const rem = i % perBase;
      const pos = Math.floor(rem / 6);
      const candIdx = rem % 6;
      const baseKind = BASE_KINDS[baseIdx];
      // A successful call proves EVERY position accepted its value's kind.
      for (let p = 0; p < f.arity; p++) {
        const kind = p === pos ? ALL[candIdx] : baseKind;
        if (kind && !types[p].includes(kind)) types[p].push(kind);
      }
    }
    typesByFn.set(f.name, types);
  }

  // ---- compose the input corpus from the configured sources ----
  const sources: string[] = opts.fuzz
    ? ["probe", "fuzz"]
    : (cfg.get("record.sources", ["fuzz"]) as string[]).includes("fuzz") && (cfg.get("record.sources", ["fuzz"]) as string[]).includes("probe")
      ? ["probe", "fuzz"]
      : opts.fuzz !== undefined && !opts.fuzz
        ? ["probe"]
        : ["probe", "fuzz"];
  const inputs: any[] = [];
  for (const f of meta.functions) {
    const types = typesByFn.get(f.name) ?? [];
    if (sources.includes("probe")) {
      for (const args of generateShaped(f.name, f.arity, types, count)) {
        inputs.push({ fn: f.name, args: args.map((a) => encode(a)) });
      }
    }
    if (sources.includes("fuzz")) {
      const fuzzRows = generateFuzzRows(
        { functions: meta.functions },
        {
          iterations: Math.max(20, Math.floor(count / 4)),
          seed: cfg.get("fuzz.seed", 20261122),
          categories: cfg.get("fuzz.categories", ["string", "unicode", "number", "bigint", "date", "array", "object", "regex", "misc"]),
          exclude: cfg.get("fuzz.exclude", [] as string[]),
        },
        typesByFn,
      ).filter((r) => r.fn === f.name);
      for (const r of fuzzRows) inputs.push({ fn: f.name, args: r.args });
    }
    if (sources.includes("traps")) {
      for (const args of generateArgs(f.name, f.arity, 8, 1)) {
        inputs.push({ fn: f.name, args: args.map((a) => encode(a)) });
      }
    }
  }

  const inputsPath = path.join(portDir, "inputs.jsonl");
  writeJsonl(inputsPath, inputs);

  const outPath = path.join(portDir, "recorded.jsonl");
  const benchPath = path.join(portDir, "bench-orig.json");
  const samplesPath = path.join(portDir, "bench-orig-samples.json");
  const r = spawnNode([driver, modulePath, inputsPath, outPath, benchPath, String(cfg.get("record.budgetMs", 300)), String(determinism), samplesPath]);
  if (!r.ok) throw new Error(`record driver failed:\n${r.stderr}\n${r.stdout}`);

  const rows = readJsonlSync(outPath);
  const casesPath = path.join(portDir, "cases.jsonl");
  writeJsonl(casesPath, rows);

  const origFiles = listSourceFiles(modulePath);
  writeRecordedFrom(portDir, meta.id, origFiles, path.dirname(modulePath));

  meta.recorded = rows.length;
  meta.recordedAt = new Date().toISOString();
  meta.originalBench = fs.existsSync(benchPath) ? readJsonSync(benchPath) : undefined;
  writeMeta(portDir, meta);

  const samples: SampleCall[] = rows.slice(0, 8).map((row: any) => ({ fn: row.fn, args: row.args, result: row.ok, error: row.error }));
  fs.writeFileSync(path.join(portDir, "TASK.md"), buildTaskMd(meta, samples));

  bumpCounter(cwd, "record");
  audit(cwd, [{ action: "record", target: meta.id, detail: `${rows.length} cases via ${sources.join("+")}` }]);

  if (!opts.json) {
    console.log(`record: ${rows.length} cases (${meta.functions.map((f) => f.name).join(", ")}) via ${sources.join(" + ")}`);
    console.log(`  original ns/call: ${Object.entries(meta.originalBench ?? {}).map(([f, ns]) => `${f}=${(ns as number).toFixed(0)}ns`).join(" ")}`);
    if (determinism) console.log(`  determinism: pinned (seed ${determinism})`);
    console.log(`  next: write port.ts, then tsa diff ${opts.port}`);
  }
  return { portDir, recorded: rows.length, cases: casesPath };
}
