/**
 * fuzzcore.ts — adversarial case engine.
 *
 * Draws values from the 60 FUZZ_GENERATORS (fuzzgen.ts), shapes them onto the
 * probe-inferred per-position types of each function (85% well-typed, 15%
 * wild), encodes them with the lossless codec (so lone surrogates, bigint,
 * cycles survive the JSONL input file), and drives the ORIGINAL to capture
 * ground truth. The result is a `.tsa/ports/<id>/fuzz.jsonl` corpus plus an
 * optional merge into cases.jsonl.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { FUZZ_GENERATORS } from "./fuzzgen.js";
import { Mulberry32, readJsonlSync, writeJsonl, appendJsonlSync, resolvePortDir, readMeta, writeMeta, spawnNode, fnv1a32, portsRoot } from "./util.js";
import { encode } from "./codec.js";
import type { FuzzGenerator, Rnd } from "./contracts.js";
import type { ProbeType } from "./generate.js";
import { bumpCounter, audit } from "./stateaudit.js";
import { loadConfigLegacy } from "./config.js";

const TYPE_CATEGORIES: Record<ProbeType, string[]> = {
  string: ["string", "unicode", "regex", "misc"],
  number: ["number", "bigint"],
  boolean: [],
  array: ["array", "object"],
  object: ["object", "array", "date", "misc"],
  null: [],
};

/** Values of generators matching the accepted types of one position. */
export function matchingGenerators(types: ProbeType[], categories: string[], exclude: string[]): FuzzGenerator[] {
  const wanted = new Set<string>();
  for (const t of types) for (const c of TYPE_CATEGORIES[t] ?? []) wanted.add(c);
  for (const c of categories) wanted.add(c);
  return FUZZ_GENERATORS.filter((g) => wanted.has(g.category) && !exclude.includes(g.id));
}

/** Deterministically generate one adversarial argument list. */
export function fuzzArgs(fnName: string, arity: number, types: ProbeType[][], rnd: Rnd, categories: string[], exclude: string[]): unknown[] {
  const args: unknown[] = [];
  for (let p = 0; p < arity; p++) {
    const accepted = types[p] ?? [];
    const wild = rnd.bool(0.15);
    const pool = matchingGenerators(accepted, wild ? categories : categories.filter((c) => (TYPE_CATEGORIES[accepted[0]] ?? []).includes(c)), exclude);
    if (pool.length === 0) {
      args.push(rnd.bool() ? rnd.str(rnd.int(0, 12)) : rnd.int(-1000, 1000));
      continue;
    }
    const gen = rnd.pick(pool);
    args.push(gen.gen(rnd));
  }
  return args;
}

/** Generate encoded input rows for every function of a port. */
export function generateFuzzRows(
  meta: { functions?: { name: string; arity: number }[] },
  opts: { iterations: number; seed: number; categories: string[]; exclude: string[] },
  typesByFn?: Map<string, ProbeType[][]>,
): { fn: string; args: unknown[] }[] {
  const out: { fn: string; args: unknown[] }[] = [];
  for (const f of meta.functions ?? []) {
    const seed = opts.seed ^ Number.parseInt(fnv1a32(f.name), 16);
    const rnd = new Mulberry32(seed);
    const types = typesByFn?.get(f.name) ?? new Array(f.arity).fill(["string", "number", "object", "array"]);
    const seen = new Set<string>();
    let attempts = 0;
    const target = opts.iterations;
    while (out.filter((r) => r.fn === f.name).length < target && attempts < target * 30) {
      attempts++;
      const args = fuzzArgs(f.name, f.arity, types, rnd, opts.categories, opts.exclude);
      const key = fnv1a32(JSON.stringify(args.map((a) => encode(a))));
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ fn: f.name, args: args.map((a) => encode(a)) });
    }
  }
  return out;
}

export interface FuzzOpts {
  port: string;
  iterations?: number;
  seed?: number;
  categories?: string[];
  exclude?: string[];
  merge?: boolean;
  module?: string;
  json?: boolean;
}

/** tsa fuzz <id>: corpus generation + optional capture against the original. */
export function cmdFuzz(opts: FuzzOpts): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const iterations = opts.iterations ?? cfg.get("fuzz.iterations", 40);
  const seed = opts.seed ?? cfg.get("fuzz.seed", 20261122);
  const categories = opts.categories ?? cfg.get("fuzz.categories", ["string", "unicode", "number", "bigint", "date", "array", "object", "regex", "misc"]);
  const exclude = opts.exclude ?? cfg.get("fuzz.exclude", [] as string[]);

  const rows = generateFuzzRows(meta, { iterations, seed, categories, exclude });
  const fuzzPath = path.join(portDir, "fuzz.jsonl");
  writeJsonl(fuzzPath, rows);

  bumpCounter(cwd, "fuzz");
  audit(cwd, [{ action: "fuzz", target: meta.id, detail: `${rows.length} adversarial cases (${categories.join(",")})` }]);

  let captured = 0;
  if (opts.merge) {
    const modulePath = path.resolve(opts.module ?? meta.module ?? "");
    if (!fs.existsSync(modulePath)) throw new Error(`original module missing (${modulePath}); pass --module`);
    const driver = path.join(__dirname, "drivers", "record.js");
    const outPath = path.join(portDir, "fuzz-captured.jsonl");
    const r = spawnNode([driver, modulePath, fuzzPath, outPath, path.join(portDir, "bench-orig.json"), String(cfg.get("record.budgetMs", 300))]);
    if (!r.ok) throw new Error(`record driver failed:\n${r.stderr}\n${r.stdout}`);
    const capturedRows = readJsonlSync(outPath);
    const casesPath = path.join(portDir, "cases.jsonl");
    appendJsonlSync(casesPath, capturedRows);
    captured = capturedRows.length;
    meta.recorded = (meta.recorded ?? 0) + capturedRows.length;
    writeMeta(portDir, meta);
  }

  const result = {
    port: meta.id,
    generated: rows.length,
    generators: FUZZ_GENERATORS.length,
    categories,
    captured,
    file: path.relative(cwd, fuzzPath),
  };
  if (!opts.json) {
    console.log(`fuzz ${meta.id}: ${rows.length} adversarial cases from ${FUZZ_GENERATORS.length} generators (${categories.join(", ")})`);
    if (captured) console.log(`  merged ${captured} captured expectations into cases.jsonl`);
    else console.log(`  next: re-run tsa record ${opts.port} --fuzz, or tsa diff ${opts.port}`);
  }
  return result;
}

/** All generator ids + traps for docs/feature index. */
export function generatorIndex(): { id: string; name: string; category: string; trap: string }[] {
  return FUZZ_GENERATORS.map((g) => ({ id: g.id, name: g.name, category: g.category, trap: g.trap }));
}

export function fuzzRoot(): string {
  return portsRoot();
}
