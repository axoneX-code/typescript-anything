/**
 * selftest.ts — the built-in, zero-dependency test runner.
 *
 *   tsa selftest [--tap] [--quiet] [-t name-filter]
 *
 * Discovers dist/test/*.test.js, runs describe/it blocks with a per-test
 * timeout, and reports a TAP-ish or human summary. The suite covers the
 * codec, tolerance/diff semantics, lexer, fuzz generators, gate rules,
 * markers (byte-exact round-trip), statistics, feature count (>= 500) and an
 * end-to-end pipeline run against examples/stringUtils.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { VERSION, term } from "./util.js";

export interface TestCtx {
  eq(a: unknown, b: unknown, msg?: string): void;
  deep(a: unknown, b: unknown, msg?: string): void;
  near(a: number, b: number, tol: number, msg?: string): void;
  ok(v: unknown, msg?: string): void;
  throws(fn: () => unknown, msg?: string): void;
}

interface Registered {
  name: string;
  fn: (t: TestCtx) => void | Promise<void>;
}

const SUITES: { name: string; tests: Registered[] }[] = [];

export function describe(name: string, body: () => void): void {
  const suite = { name, tests: [] as Registered[] };
  SUITES.push(suite);
  const prev = pushTarget;
  pushTarget = suite.tests;
  try {
    body();
  } finally {
    pushTarget = prev;
  }
}

let pushTarget: Registered[] | null = null;

export function it(name: string, fn: (t: TestCtx) => void | Promise<void>): void {
  if (pushTarget) pushTarget.push({ name, fn });
}

function makeCtx(file: string, test: string): TestCtx {
  const fail = (msg: string): never => {
    throw new Error(`${file} :: ${test} :: ${msg}`);
  };
  return {
    eq(a, b, msg) {
      if (a !== b) fail(`${msg ?? "eq"}: ${String(a)} !== ${String(b)}`);
    },
    deep(a, b, msg) {
      if (JSON.stringify(a) !== JSON.stringify(b)) fail(`${msg ?? "deep"}: ${JSON.stringify(a)} !== ${JSON.stringify(b)}`);
    },
    near(a, b, tol, msg) {
      const scale = Math.max(Math.abs(a), Math.abs(b), 1);
      if (Math.abs(a - b) > tol * scale) fail(`${msg ?? "near"}: ${a} vs ${b}`);
    },
    ok(v, msg) {
      if (!v) fail(`${msg ?? "ok"}: got ${String(v)}`);
    },
    throws(fn, msg) {
      try {
        fn();
      } catch {
        return;
      }
      fail(`${msg ?? "throws"}: no exception thrown`);
    },
  };
}

export interface SelftestOpts {
  tap?: boolean;
  quiet?: boolean;
  filter?: string;
  json?: boolean;
}

export async function cmdSelftest(opts: SelftestOpts): Promise<any> {
  const t0 = Date.now();
  const testDir = path.join(__dirname, "test");
  if (!fs.existsSync(testDir)) throw new Error(`no test dir at ${testDir} (build first: npm run build)`);

  const files = fs.readdirSync(testDir).filter((f) => f.endsWith(".test.js")).sort();
  for (const f of files) {
    try {
      require(path.join(testDir, f));
    } catch (e: any) {
      if (!opts.tap) console.error(`load failed: ${f}: ${e?.message}`);
    }
  }

  let pass = 0;
  let fail = 0;
  const failures: string[] = [];
  const testsRan: { suite: string; name: string; ok: boolean; ms: number }[] = [];

  for (const suite of SUITES) {
    for (const test of suite.tests) {
      if (opts.filter && !(`${suite.name} ${test.name}`.toLowerCase().includes(opts.filter.toLowerCase()))) continue;
      const t1 = Date.now();
      let ok = true;
      try {
        await withTimeout(test.fn(makeCtx("", `${suite.name}/${test.name}`)), 20000);
      } catch (e: any) {
        ok = false;
        failures.push(String(e?.message ?? e));
      }
      const ms = Date.now() - t1;
      testsRan.push({ suite: suite.name, name: test.name, ok, ms });
      if (ok) pass++;
      else fail++;
      if (opts.tap) {
        console.log(`${ok ? "ok" : "not ok"} ${testsRan.length} - ${suite.name} :: ${test.name}`);
      } else if (!opts.quiet) {
        console.log(`  ${ok ? term.ok("ok  ") : term.err("FAIL")} ${suite.name} :: ${test.name} ${term.dim(`${ms}ms`)}`);
      }
    }
  }

  const totalMs = Date.now() - t0;
  const summary = { tool: "typescript-anything", version: VERSION, files: files.length, tests: testsRan.length, pass, fail, totalMs };
  if (opts.tap) {
    console.log(`1..${testsRan.length}`);
    console.log(`# pass=${pass} fail=${fail} ${totalMs}ms`);
  } else {
    console.log(`selftest: ${pass}/${testsRan.length} passed, ${fail} failed (${files.length} files, ${totalMs}ms)`);
    for (const f of failures) console.log(`  ${term.err("FAIL")} ${f}`);
  }
  if (fail > 0) process.exitCode = 1;
  return summary;
}

function withTimeout(p: Promise<void> | void, ms: number): Promise<void> {
  if (p === undefined || p === null) return Promise.resolve();
  return Promise.race([
    p as Promise<void>,
    new Promise<void>((_r, rej) => setTimeout(() => rej(new Error(`timeout after ${ms}ms`)), ms)),
  ]);
}
