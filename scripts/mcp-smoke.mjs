#!/usr/bin/env node
// MCP handshake smoke test: initialize -> tools/list -> tools/call -> ping.
// Exits non-zero on any failure. Usage: node scripts/mcp-smoke.mjs

import { spawn } from "node:child_process";
import * as path from "node:path";
import * as url from "node:url";

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "dist", "main.js");

const child = spawn(process.execPath, [cli, "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
let buf = "";
const results = [];

child.stdout.setEncoding("utf8");
child.stdout.on("data", (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (line) {
      try {
        results.push(JSON.parse(line));
      } catch {
        /* partial line */
      }
    }
  }
});

const send = (obj) => child.stdin.write(JSON.stringify(obj) + "\n");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  send({ jsonrpc: "2.0", id: 3, method: "ping" });
  await wait(500);
  send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "tsa_features", arguments: {} } });
  await wait(1500);
  child.stdin.end();
  await wait(200);
  child.kill();

  const byId = new Map(results.filter((r) => r.id !== null).map((r) => [r.id, r]));
  const init = byId.get(1);
  const tools = byId.get(2);
  const ping = byId.get(3);
  const call = byId.get(4);

  const failures = [];
  if (!init?.result?.serverInfo?.version) failures.push("initialize failed");
  if (!init?.result?.instructions) failures.push("instructions missing");
  if (!Array.isArray(tools?.result?.tools) || tools.result.tools.length < 20) failures.push(`tools/list broken (${tools?.result?.tools?.length ?? 0} tools)`);
  if (ping?.result === undefined) failures.push("ping failed");
  if (call?.result?.isError === true) failures.push("tools/call failed");
  const total = call?.result?.structuredContent?.total;

  if (failures.length > 0) {
    console.error("mcp-smoke: FAIL — " + failures.join("; "));
    process.exit(1);
  }
  console.log(`mcp-smoke: PASS — ${tools.result.tools.length} tools, handshake ok, features=${total}`);
}

main();
