/**
 * Record driver: runs INSIDE the target project as a node child process.
 *
 *   node dist/drivers/record.js <absModule> <absInputs.jsonl> <absOut.jsonl> [bench.json] [budgetMs] [determinismSeed]
 *
 * For every generated input it imports the ORIGINAL module, calls the target
 * function, and writes one encoded result line:
 *   {"fn":name,"args":[encoded...],"ok":encoded}  |  {"fn":name,"args":[...],"error":"message"}
 * Inputs may be ENCODED (codec markers) — they are decoded before the call so
 * adversarial values (lone surrogates, bigint, cyclic objects) survive the
 * JSONL hop. With a determinism seed, Math.random/Date.now are pinned so
 * pseudo-random originals record reproducibly.
 * It also times the original per function (mean ns/call) into bench.json.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { encode, decode } from "../codec.js";

// Real ESM import from CommonJS: TypeScript rewrites bare `import(x)` to
// require(x) in CJS output, which rejects file:// URLs of ESM modules.
const dynamicImport = new Function("specifier", "return import(specifier);") as (s: string) => Promise<any>;

function applyDeterminism(seed: number): void {
  if (!(seed > 0)) return;
  let s = seed >>> 0;
  const rnd = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  (Math as any).random = rnd;
  const fixed = 1_736_000_000_000;
  const fixedNow = () => fixed;
  Date.now = fixedNow;
  (globalThis as any).performance = Object.assign({}, (globalThis as any).performance, { now: () => fixed });
}

async function callWithTimeout(fn: (...a: any[]) => any, args: any[], ms: number): Promise<any> {
  return await Promise.race([
    new Promise((resolve, reject) => {
      try {
        const r = fn(...args);
        if (r && typeof r.then === "function") r.then(resolve, reject);
        else resolve(r);
      } catch (e) {
        reject(e);
      }
    }),
    new Promise((_resolve, reject) => setTimeout(() => reject(new Error("tsa:timeout")), ms)),
  ]);
}

async function main(): Promise<void> {
  const [, , modArg, inputsArg, outArg, benchArg, budgetArg, detArg, samplesArg] = process.argv;
  if (!modArg || !inputsArg || !outArg) {
    console.error("record driver: <module> <inputs.jsonl> <out.jsonl> [bench.json] [budgetMs] [determinismSeed]");
    process.exit(2);
  }
  const perCaseTimeout = 10_000;
  applyDeterminism(Number(detArg ?? 0));

  const mod: any = await dynamicImport(pathToFileURL(path.resolve(modArg)).href);
  const merged: any =
    mod && mod.default !== undefined && typeof mod.default === "object"
      ? Object.assign({}, mod.default, mod)
      : mod;

  const inputs: { fn: string; args: any[] }[] = fs
    .readFileSync(inputsArg, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  const out: string[] = [];
  const bench: { [fn: string]: number } = {};
  const budgetMs = Number(budgetArg ?? 300);

  const groups = new Map<string, any[][]>();
  for (const c of inputs) {
    if (!groups.has(c.fn)) groups.set(c.fn, []);
    groups.get(c.fn)!.push(c.args);
  }

  for (const [fn, argList] of groups) {
    const target: any = merged && (merged[fn] ?? (merged.default && merged.default[fn]));
    if (typeof target !== "function") {
      for (const args of argList) out.push(JSON.stringify({ fn, args, missing: true }));
      continue;
    }
    for (const args of argList) {
      const decoded = args.map((a) => decode(a));
      let line: any;
      try {
        const r = await callWithTimeout(target, decoded, perCaseTimeout);
        line = { fn, args, ok: encode(r) };
      } catch (e: any) {
        line = { fn, args, error: String(e && e.message ? e.message : e) };
      }
      out.push(JSON.stringify(line));
    }
    // micro-bench the ORIGINAL on up to 20 of its cases
    const benchArgs = argList.slice(0, 20).map((a) => a.map((x: any) => decode(x)));
    const times: number[] = [];
    const deadline = Date.now() + budgetMs;
    let passes = 0;
    while (times.length < 3 || (Date.now() < deadline && passes < 200)) {
      const idx = passes % Math.max(1, benchArgs.length);
      const a = benchArgs[idx];
      const t0 = process.hrtime.bigint();
      try {
        const r = target(...a);
        if (r && typeof r.then === "function") await r;
      } catch {
        /* timing only */
      }
      const t1 = process.hrtime.bigint();
      times.push(Number(t1 - t0));
      passes++;
      if (benchArgs.length === 0) break;
    }
    bench[fn] = times.length > 0 ? times.reduce((a, b) => a + b, 0) / times.length : NaN;
  }

  fs.writeFileSync(outArg, out.join("\n") + "\n");
  if (benchArg) fs.writeFileSync(benchArg, JSON.stringify(bench, null, 2));
  if (benchArg && samplesArg) {
    const samples: { [fn: string]: number[] } = {};
    for (const [fn, argList] of groups) {
      const targetFn: any = merged && (merged[fn] ?? (merged.default && merged.default[fn]));
      if (typeof targetFn !== "function") continue;
      const benchArgs = argList.slice(0, 20).map((a) => a.map((x: any) => decode(x)));
      const times: number[] = [];
      for (let pass = 0; pass < 30 && benchArgs.length > 0; pass++) {
        const a = benchArgs[pass % benchArgs.length];
        const t0 = process.hrtime.bigint();
        try {
          const r = targetFn(...a);
          if (r && typeof r.then === "function") await r;
        } catch {
          /* timing only */
        }
        times.push(Number(process.hrtime.bigint()) - Number(t0));
      }
      samples[fn] = times;
    }
    fs.writeFileSync(samplesArg, JSON.stringify(samples, null, 2));
  }
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
