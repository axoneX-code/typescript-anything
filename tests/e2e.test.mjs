import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const CLI = path.join(REPO, "dist", "main.js");
const EX = path.join(REPO, "examples", "slugify");

function tsa(args, opts = {}) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", timeout: 120_000, ...opts });
}

const GOOD_PORT = `const ACCENTS: Record<string, string> = {
  à: "a", á: "a", â: "a", ä: "a", ã: "a", å: "a", è: "e", é: "e", ê: "e", ë: "e",
  ì: "i", í: "i", î: "i", ï: "i", ò: "o", ó: "o", ô: "o", ö: "o", õ: "o", ù: "u",
  ú: "u", û: "u", ü: "u", ý: "y", ñ: "n", ç: "c", ß: "ss",
};

export function slugify(input: string, separator?: string): string {
  if (typeof input !== "string") throw new Error("slugify: input must be a string");
  const sep = separator === undefined ? "-" : separator;
  if (typeof sep !== "string" || sep.length === 0) throw new Error("slugify: bad separator");
  let s = "";
  for (let i = 0; i < input.length; i++) s += ACCENTS[input[i]] || input[i];
  s = s.replace(/[^\\w\\s-]/g, "").replace(/[\\s_-]+/g, " ").trim().toLowerCase();
  let out = "";
  for (let i = 0; i < s.length; i++) out += s[i] === " " ? sep : s[i];
  return out;
}

export function slugifyLen(input: string, separator?: string): number {
  return slugify(input, separator).length;
}
`;

const BAD_PORT = `export function slugify(input: any, separator?: any): any {
  return "deliberately-wrong";
}

export function slugifyLen(input: any, separator?: any): any {
  return 0;
}
`;

test("e2e: bridge -> record -> port -> diff PASS -> gate -> enable/disable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-e2e-"));
  fs.cpSync(EX, path.join(dir, "ex"), { recursive: true });
  const module = path.join(dir, "ex", "index.js");

  // bridge
  let r = tsa(["bridge", "--id", "slug", "--module", module], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const portDir = path.join(dir, ".tsa", "ports", "slug");
  assert.ok(fs.existsSync(path.join(portDir, "TASK.md")));

  // record
  r = tsa(["record", "slug", "--count", "40"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const cases = fs.readFileSync(path.join(portDir, "cases.jsonl"), "utf8").trim().split("\n");
  assert.ok(cases.length > 40, `expected trap-laden cases, got ${cases.length}`);
  assert.ok(fs.existsSync(path.join(portDir, "recorded-from.json")));
  assert.ok(fs.existsSync(path.join(portDir, "bench-orig.json")));

  // wrong port must FAIL
  fs.writeFileSync(path.join(portDir, "port.ts"), BAD_PORT);
  r = tsa(["diff", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0); // command ran
  const diffJson = JSON.parse(fs.readFileSync(path.join(portDir, "diff.json"), "utf8"));
  assert.ok(diffJson.failed > 0, "wrong port must fail the diff");

  // good port must PASS
  fs.writeFileSync(path.join(portDir, "port.ts"), GOOD_PORT);
  r = tsa(["diff", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const diff2 = JSON.parse(fs.readFileSync(path.join(portDir, "diff.json"), "utf8"));
  assert.strictEqual(diff2.failed, 0, JSON.stringify(diff2.mismatches.slice(0, 3)));
  assert.strictEqual(diff2.missing, 0);

  // bench
  r = tsa(["bench", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const bench = JSON.parse(fs.readFileSync(path.join(portDir, "bench.json"), "utf8"));
  assert.ok(bench.rows.length >= 2);
  assert.ok(isFinite(bench.geometricMeanSpeedup));

  // gate
  r = tsa(["gate", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes("PASS"), r.stdout);

  // enable / kill switch / disable (byte-for-byte restore)
  const before = fs.readFileSync(module, "utf8");
  r = tsa(["enable", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  const afterEnable = fs.readFileSync(module, "utf8");
  assert.ok(afterEnable.includes(">>> typescript-anything: slug >>>"));
  const check = spawnSync(
    process.execPath,
    ["-e", `const m = require(${JSON.stringify(module)}); console.log(m.slugify("Héllo Wörld!"));`],
    { cwd: dir, encoding: "utf8" }
  );
  assert.strictEqual(check.stdout.trim(), "hello-world");
  const checkOrig = spawnSync(
    process.execPath,
    ["-e", `process.env.TSA_DISABLE="1"; const m = require(${JSON.stringify(module)}); console.log(m.slugify("Héllo Wörld!"));`],
    { cwd: dir, encoding: "utf8" }
  );
  assert.strictEqual(checkOrig.stdout.trim(), "hello-world");

  r = tsa(["disable", "slug"], { cwd: dir });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(fs.readFileSync(module, "utf8"), before, "disable must restore the original byte-for-byte");
});

test("e2e: gate fails a stubbed port", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tsa-e2e2-"));
  fs.cpSync(EX, path.join(dir, "ex"), { recursive: true });
  const module = path.join(dir, "ex", "index.js");
  assert.strictEqual(tsa(["bridge", "--id", "slug2", "--module", module], { cwd: dir }).status, 0);
  assert.strictEqual(tsa(["record", "slug2", "--count", "10"], { cwd: dir }).status, 0);
  const r = tsa(["gate", "slug2"], { cwd: dir });
  assert.notStrictEqual(r.status, 0);
  assert.ok(r.stdout.includes("todo") || r.stdout.includes("behavior") || r.stdout.includes("FAIL"));
});

test("mcp: initialize + tools/list + a doctor call", () => {
  const payload = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "tsa_doctor", arguments: {} } },
  ].map((m) => JSON.stringify(m)).join("\n") + "\n";
  const r = spawnSync(process.execPath, [CLI, "mcp"], { input: payload, encoding: "utf8", timeout: 30_000 });
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  assert.strictEqual(lines[0].result.protocolVersion, "2025-06-18");
  const names = lines[1].result.tools.map((t) => t.name);
  assert.ok(names.includes("tsa_diff") && names.includes("tsa_record"));
  assert.strictEqual(lines[2].result.structuredContent.ok, true);
});
