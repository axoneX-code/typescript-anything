/**
 * Replay driver: runs the compiled TypeScript PORT against recorded cases.
 *
 *   node dist/drivers/replay.js <absPort.js> <absCases.jsonl> <absOut.jsonl>
 *
 * Writes one line per case: {"fn","args","actual":{"ok":...}|{"error":"..."}}
 * mirroring rust-anything's diff.mjs (expected side lives in cases.jsonl).
 */

import * as fs from "node:fs";
import { encode, decode } from "../codec.js";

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
    new Promise((_r, reject) => setTimeout(() => reject(new Error("tsa:timeout")), ms)),
  ]);
}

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
  Date.now = () => fixed;
  (globalThis as any).performance = Object.assign({}, (globalThis as any).performance, { now: () => fixed });
}

async function main(): Promise<void> {
  const [, , portArg, casesArg, outArg, detArg] = process.argv;
  if (!portArg || !casesArg || !outArg) {
    console.error("replay driver: <port.js> <cases.jsonl> <out.jsonl> [determinismSeed]");
    process.exit(2);
  }
  applyDeterminism(Number(detArg ?? 0));
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const port: any = require(fs.realpathSync(portArg));
  const cases: { fn: string; args: any[] }[] = fs
    .readFileSync(casesArg, "utf8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

  const out: string[] = [];
  for (const c of cases) {
    const target = port[c.fn];
    if (typeof target !== "function") {
      out.push(JSON.stringify({ fn: c.fn, args: c.args, actual: { missing: true } }));
      continue;
    }
    const decoded = (c.args as any[]).map((a) => decode(a));
    let actual: any;
    try {
      const r = await callWithTimeout(target, decoded, 10_000);
      actual = { ok: encode(r) };
    } catch (e: any) {
      actual = { error: String(e && e.message ? e.message : e) };
    }
    out.push(JSON.stringify({ fn: c.fn, args: c.args, actual }));
  }
  fs.writeFileSync(outArg, out.join("\n") + "\n");
}

main().catch((e) => {
  console.error(String(e && e.stack ? e.stack : e));
  process.exit(1);
});
