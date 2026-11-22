/**
 * Port bench driver: times the compiled PORT with the same methodology the
 * record driver uses for the original (mean ns/call over recorded inputs,
 * adaptive pass count within a time budget), so speedup numbers are
 * apples-to-apples. Also writes per-iteration samples (bench-*-samples.json)
 * so the bench command can run a Welch t-test and compute percentiles.
 *
 *   node dist/drivers/benchport.js <absPort.js> <absCases.jsonl> <absOut.json> [budgetMs] [absSamples.json]
 */

import * as fs from "node:fs";
import { decode } from "../codec.js";

function main(): void {
  const [, , portArg, casesArg, outArg, budgetArg, samplesArg] = process.argv;
  if (!portArg || !casesArg || !outArg) {
    console.error("bench driver: <port.js> <cases.jsonl> <out.json> [budgetMs] [samples.json]");
    process.exit(2);
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const port: any = require(fs.realpathSync(portArg));
  const cases: { fn: string; args: any[] }[] = fs
    .readFileSync(casesArg, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  const budgetMs = Number(budgetArg ?? 300);
  const bench: { [fn: string]: number } = {};
  const samples: { [fn: string]: number[] } = {};

  const groups = new Map<string, any[][]>();
  for (const c of cases) {
    if (!groups.has(c.fn)) groups.set(c.fn, []);
    groups.get(c.fn)!.push(c.args);
  }

  for (const [fn, argList] of groups) {
    const target = port[fn];
    if (typeof target !== "function") continue;
    const benchArgs = argList.slice(0, 20).map((a) => (a as any[]).map((x) => decode(x)));
    const times: number[] = [];
    const deadline = Date.now() + budgetMs;
    let passes = 0;
    while ((times.length < 3 || Date.now() < deadline) && passes < 200) {
      const a = benchArgs[passes % Math.max(1, benchArgs.length)];
      const t0 = process.hrtime.bigint();
      try {
        target(...a);
      } catch {
        /* timing only */
      }
      const t1 = process.hrtime.bigint();
      times.push(Number(t1 - t0));
      passes++;
      if (benchArgs.length === 0) break;
    }
    bench[fn] = times.length > 0 ? times.reduce((x, y) => x + y, 0) / times.length : NaN;
    samples[fn] = times;
  }
  fs.writeFileSync(outArg, JSON.stringify(bench, null, 2));
  if (samplesArg) fs.writeFileSync(samplesArg, JSON.stringify(samples, null, 2));
}

main();
