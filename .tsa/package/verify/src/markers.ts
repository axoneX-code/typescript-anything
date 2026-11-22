/**
 * Enable/disable marker blocks in the ORIGINAL source file, mirroring
 * fast-anything's markers (backend.rs): edits are wrapped in
 *   // >>> typescript-anything: <id> >>>
 *   ...
 *   // <<< typescript-anything: <id> <<<
 * and stripping restores the file byte-for-byte (CRLF aware).
 *
 * The v2 shim honors THREE kill switches, evaluated at module load:
 *   TSA_DISABLE=1            global: every enabled unit falls back
 *   TSA_UNIT_<ID>=1          per-unit: just this unit falls back
 *   canary <id> --pct N      percentage rollout: the port activates for ~N%
 *                            of processes (deterministic hash of id+pid)
 */

import * as fs from "node:fs";
import { sha256Hex } from "./util";

export function markerOpen(id: string, comment = "//"): string {
  return `${comment} >>> typescript-anything: ${id} >>>`;
}

export function markerClose(id: string, comment = "//"): string {
  return `${comment} <<< typescript-anything: ${id} <<<`;
}

function newlineOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function stripMarked(text: string, id: string): string {
  const open = markerOpen(id);
  let out = text;
  let guard = 0;
  for (;;) {
    guard++;
    if (guard > 100) break;
    const oi = out.indexOf(open);
    if (oi === -1) break;
    // find the start-of-line of the open marker
    let lineStart = oi;
    while (lineStart > 0 && out[lineStart - 1] !== "\n") lineStart--;
    const close = markerClose(id);
    const ci = out.indexOf(close, oi);
    if (ci === -1) break;
    let end = ci + close.length;
    // consume the rest of the close line
    while (end < out.length && out[end] !== "\n") end++;
    if (out[end] === "\n") end++;
    out = out.slice(0, lineStart) + out.slice(end);
  }
  return out;
}

export function appendMarked(file: string, id: string, body: string): void {
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const nl = newlineOf(text || "\n");
  const stripped = stripMarked(text, id);
  const block = [markerOpen(id), body.trim(), markerClose(id)].join(nl);
  const next = (stripped.length > 0 ? stripped.replace(/\s*$/, "") + nl : "") + block + nl;
  fs.writeFileSync(file, next);
}

export function hasMarked(file: string, id: string): boolean {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text.includes(markerOpen(id));
  } catch {
    return false;
  }
}

/** Per-unit env switch name: TSA_UNIT_SLUGIFY. */
export function unitEnvName(id: string): string {
  return "TSA_UNIT_" + id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

export function enableShim(id: string, portJsRel: string, fnNames: string[]): string {
  return enableShimAdvanced(id, portJsRel, fnNames, {});
}

export function enableShimAdvanced(id: string, portJsRel: string, fnNames: string[], opts: { canaryPct?: number; version?: string }): string {
  const fns = JSON.stringify(fnNames);
  const pct = opts.canaryPct ?? 100;
  const version = opts.version ?? "2";
  const envUnit = unitEnvName(id);
  return [
    `// typescript-anything v${version} verified port active.`,
    `// Kill switches: TSA_DISABLE=1 (all units), ${envUnit}=1 (this unit).`,
    "(function () {",
    "  var __active = true;",
    "  try { if (process.env.TSA_DISABLE) __active = false; } catch (__e) {}",
    `  try { if (process.env.${envUnit}) __active = false; } catch (__e) {}`,
    `  if (__active && ${pct} < 100) {`,
    `    var __s = ${JSON.stringify(id)} + \"|\" + (typeof process !== \"undefined\" && process.pid ? process.pid : 0);`,
    "    var __h = 2166136261;",
    "    for (var __i = 0; __i < __s.length; __i++) { __h ^= __s.charCodeAt(__i); __h = Math.imul(__h, 16777619) >>> 0; }",
    `    __active = (__h % 100) < ${pct};`,
    "  }",
    "  if (__active) {",
    "    try {",
    `      var __tsaPort = require(${JSON.stringify(portJsRel)});`,
    `      var __keys = ${fns};`,
    "      for (var __j = 0; __j < __keys.length; __j++) {",
    "        if (module.exports[__keys[__j]] !== undefined) module.exports[__keys[__j]] = __tsaPort[__keys[__j]];",
    "      }",
    "    } catch (__e) { /* fall back to the original above */ }",
    "  }",
    "})();",
  ].join("\n");
}

/** Integrity pair for enable/disable round-trip proof. */
export function fileIntegrity(file: string): { sha256: string; bytes: number } {
  const buf = fs.readFileSync(file);
  return { sha256: sha256Hex(buf), bytes: buf.length };
}
