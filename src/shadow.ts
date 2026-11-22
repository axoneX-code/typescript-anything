/**
 * shadow.ts — live shadow-traffic capture harness generator.
 *
 *   tsa shadow <id> [--out file]
 *
 * Writes a shadow.js the app requires at entry: it wraps the ORIGINAL
 * module's exports so every live call is ALSO replayed against the port
 * (fire-and-forget) and every mismatch is appended to
 * .tsa/shadow-<id>.jsonl with both encoded sides. Zero production risk:
 * the port result is never returned, only compared.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePortDir, readMeta, tsaRoot } from "./util.js";
import { audit } from "./stateaudit.js";

export function cmdShadow(opts: { port: string; out?: string; json?: boolean }): any {
  const cwd = process.cwd();
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  if (!meta.module) throw new Error("port has no original module in meta.json");
  const portJs = path.join(portDir, "port.compiled.js");
  if (!fs.existsSync(portJs)) throw new Error(`port.compiled.js missing — run tsa build ${opts.port} first`);
  const out = opts.out ?? path.join(tsaRoot(cwd), `shadow-${meta.id}.js`);
  const logFile = path.join(tsaRoot(cwd), `shadow-${meta.id}.jsonl`);

  const code = [
    "// typescript-anything shadow harness — compares live traffic against the port,",
    "// never returns the port's result. Load once at the app entry point.",
    `(function () {`,
    `  var __orig = require(${JSON.stringify(path.resolve(meta.module))});`,
    `  var __port = require(${JSON.stringify(path.resolve(portJs))});`,
    `  var __fs = require('fs');`,
    `  var __log = ${JSON.stringify(logFile)};`,
    `  function __enc(v) {`,
    `    try { var s = JSON.stringify(v); return s === undefined ? '"$undefined"' : s; }`,
    `    catch (e) { return JSON.stringify({ cycle: true }); }`,
    `  }`,
    `  require.cache[require.resolve(${JSON.stringify(path.resolve(meta.module))})].exports = new Proxy({}, {`,
    `    get: function (_t, k) {`,
    `      var o = __orig[k];`,
    `      if (typeof o !== 'function') return o;`,
    `      var p = __port[k];`,
    `      return function () {`,
    `        var args = Array.prototype.slice.call(arguments);`,
    `        var r, pr, threw = null, pthrew = null;`,
    `        try { r = o.apply(null, args); } catch (e) { threw = String(e && e.message ? e.message : e); }`,
    `        if (typeof p === 'function') {`,
    `          try { pr = p.apply(null, args); } catch (e) { pthrew = String(e && e.message ? e.message : e); }`,
    `          if ((typeof pr !== 'object' || typeof r !== 'object' || __enc(pr) !== __enc(r)) && String(pr) !== String(r)) {`,
    `            try { __fs.appendFileSync(__log, JSON.stringify({ ts: Date.now(), fn: k, args: args.map(__enc), orig: threw === null ? __enc(r) : { error: threw }, port: pthrew === null ? __enc(pr) : { error: pthrew } }) + '\\n'); } catch (_) {}`,
    `          }`,
    `        }`,
    `        if (threw !== null) { var e = new Error(threw); throw e; }`,
    `        return r;`,
    `      };`,
    `    }`,
    `  });`,
    `})();`,
  ].join("\n");
  fs.writeFileSync(out, code);
  audit(cwd, [{ action: "shadow", target: path.relative(cwd, out), detail: meta.id }]);
  const result = { file: path.relative(cwd, out), log: path.relative(cwd, logFile) };
  if (!opts.json) {
    console.log(`shadow: wrote ${result.file}`);
    console.log(`  require it at the app entry; mismatches append to ${result.log}`);
    console.log(`  inspect: tsa cases ${opts.port} --errors, or cat ${result.log}`);
  }
  return result;
}
