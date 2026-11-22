/** Marker protocol: every source transform is wrapped in reversible markers. */
import * as fs from 'node:fs';
import { sha256Hex } from './util.js';

export const MARK_BEGIN_PREFIX = '>>> typescript-anything: ';
export const MARK_END_PREFIX = '<<< typescript-anything: ';

export function markBegin(id: string): string {
  return `// ${MARK_BEGIN_PREFIX}${id} >>>`;
}

export function markEnd(id: string): string {
  return `// ${MARK_END_PREFIX}${id} <<<`;
}

export interface MarkerStats {
  begin: number;
  end: number;
  ids: string[];
  unbalanced: string[];
}

/** Parse marker blocks; detect unbalanced or unterminated blocks (CRLF-safe). */
export function countMarkers(text: string): MarkerStats {
  const ids: string[] = [];
  const unbalanced: string[] = [];
  const beginRe = /^[ \t]*\/\/ >>> typescript-anything: ([a-z0-9:-]+) >>>[ \t]*\r?\n?/gm;
  const endRe = /^[ \t]*\/\/ <<< typescript-anything: ([a-z0-9:-]+) <<<[ \t]*\r?\n?/gm;
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = beginRe.exec(text)) !== null) {
    stack.push(m[1]!);
    ids.push(m[1]!);
  }
  const endIds: string[] = [];
  while ((m = endRe.exec(text)) !== null) endIds.push(m[1]!);
  for (const id of endIds) {
    const idx = stack.lastIndexOf(id);
    if (idx === -1) { unbalanced.push(`end without begin: ${id}`); continue; }
    stack.splice(idx, 1);
  }
  for (const id of stack) unbalanced.push(`begin without end: ${id}`);
  return { begin: ids.length, end: endIds.length, ids, unbalanced };
}

/**
 * Remove marker blocks (begin line .. end line inclusive, plus the newline
 * that follows). Everything else is preserved byte-exactly, CRLF included.
 */
export function stripMarkerBlocks(text: string, onlyId?: string): { text: string; removed: number } {
  const parts: string[] = [];
  let pos = 0;
  let removed = 0;
  for (;;) {
    const beginIdx = text.indexOf('// >>> typescript-anything: ', pos);
    if (beginIdx === -1) break;
    const lineEnd = text.indexOf('\n', beginIdx);
    const header = text.slice(beginIdx, lineEnd === -1 ? text.length : lineEnd);
    const m = header.match(/^\/\/ >>> typescript-anything: ([a-z0-9:-]+) >>>/);
    if (!m) { pos = beginIdx + 1; continue; } // looks like a marker but isn't; advance
    const id = m[1]!;
    const endToken = `// <<< typescript-anything: ${id} <<<`;
    const endIdx = text.indexOf(endToken, beginIdx);
    if (endIdx === -1) { pos = beginIdx + 1; continue; } // unterminated block: leave untouched
    let cutEnd = endIdx + endToken.length;
    if (text[cutEnd] === '\n') cutEnd += 1;
    else if (text[cutEnd] === '\r' && text[cutEnd + 1] === '\n') cutEnd += 2;
    if (onlyId && id !== onlyId) { pos = cutEnd; continue; } // skip other blocks
    parts.push(text.slice(pos, beginIdx));
    pos = cutEnd;
    removed++;
  }
  parts.push(text.slice(pos));
  return { text: parts.join(''), removed };
}

// ---------------------------------------------------------------------------
// Legacy v2 marker API (enable/disable block editing on the ORIGINAL source
// file). The v2 engine (enable, verify, drivers, tests) depends on this
// surface; bodies are preserved verbatim from v2.
// ---------------------------------------------------------------------------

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
