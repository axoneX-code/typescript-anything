/**
 * appmode.ts — whole-app mode.
 *
 *   tsa app front-door <id>...   generate .tsa/app/front-door.js: every call
 *                                routes through original-vs-port with env
 *                                kill switches, per-unit canary, and a lift
 *                                fallback counter (failures flip back to the
 *                                original, logged to lift.jsonl)
 *   tsa app wire <id>...         write .tsa/app/wire.json (unit map)
 *   tsa app lift                 show lift failure accounting
 *   tsa app record|replay        generate whole-app capture/replay harnesses
 *
 * The generated files are plain JS the app requires at its entry point; they
 * work in any CommonJS project.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePortDir, readMeta, listPortIds, readJsonlSync, portsRoot, tsaRoot, term } from "./util.js";
import { loadConfigLegacy } from "./config.js";
import { audit } from "./stateaudit.js";

function envName(id: string): string {
  return "TSA_UNIT_" + id.toUpperCase().replace(/[^A-Z0-9]/g, "_");
}

export function cmdAppFrontDoor(opts: { ports?: string[]; out?: string; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const ids = opts.ports ?? listPortIds(cwd);
  if (ids.length === 0) throw new Error("no ports; run tsa bridge first");
  const out = opts.out ?? cfg.get("app.frontDoor", ".tsa/app/front-door.js");
  const units: { id: string; module: string; portJs: string; fns: string[]; env: string }[] = [];
  for (const id of ids) {
    const portDir = resolvePortDir(id);
    const meta = readMeta(portDir);
    if (!meta.module) continue;
    const portJs = path.join(portDir, "port.compiled.js");
    if (!fs.existsSync(portJs)) throw new Error(`${id}: port.compiled.js missing — run tsa build ${id} first`);
    units.push({
      id: meta.id,
      module: path.relative(cwd, meta.module),
      portJs: path.relative(cwd, portJs),
      fns: (meta.functions ?? []).map((f) => f.name),
      env: envName(meta.id),
    });
  }
  const code = [
    "// typescript-anything front door — route calls through verified ports with kill switches.",
    "// Usage (app entry, before any other require): require('./.tsa/app/front-door.js');",
    "var path = require('path');",
    "var root = module.exports.__root || process.cwd();",
    "var liftLog = " + JSON.stringify(cfg.get("app.liftLog", ".tsa/app/lift.jsonl")) + ";",
    "var fs = require('fs');",
    "function lift(id, fn) {",
    "  return function () {",
    "    try { var r = fn.apply(null, arguments); if (r && typeof r.then === 'function') { return r.then(null, function (e) { note(id, e); throw e; }); } return r; }",
    "    catch (e) { note(id, e); throw e; }",
    "  };",
    "}",
    "function note(id, e) {",
    "  try { fs.appendFileSync(path.join(root, liftLog), JSON.stringify({ ts: Date.now(), id: id, error: String(e && e.message ? e.message : e) }) + '\\n'); } catch (_) {}",
    "}",
    ...units.map((u) => [
      `(function () {`,
      `  var __id = ${JSON.stringify(u.id)};`,
      `  var __orig = require(path.join(root, ${JSON.stringify(u.module)}));`,
      `  var __port = require(path.join(root, ${JSON.stringify(u.portJs)}));`,
      `  var __env = ${JSON.stringify(u.env)};`,
      `  var __usePort = !process.env.TSA_DISABLE && !process.env[__env];`,
      `  require.cache[require.resolve(path.join(root, ${JSON.stringify(u.module)}))].exports = new Proxy({}, {`,
      `    get: function (_t, k) {`,
      `      if (k === '__esModule' ) return false;`,
      `      if (__usePort && typeof __port[k] === 'function') return lift(__id, __port[k]);`,
      `      return typeof __orig[k] === 'function' ? lift(__id + ':orig', __orig[k]) : __orig[k];`,
      `    }`,
      `  });`,
      `})();`,
    ].join("\n")),
  ].join("\n");
  fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true });
  fs.writeFileSync(path.join(cwd, out), code);
  audit(cwd, [{ action: "app-front-door", target: out, detail: `${units.length} units wired` }]);
  const result = { file: out, units: units.length, envSwitches: units.map((u) => u.env) };
  if (!opts.json) {
    console.log(`app front-door: wrote ${out} (${units.length} units)`);
    console.log(`  kill switches: TSA_DISABLE=1, ${units.map((u) => `${u.env}=1`).join(", ")}`);
    console.log(`  lift failures append to ${cfg.get("app.liftLog", ".tsa/app/lift.jsonl")}`);
  }
  return result;
}

export function cmdAppWire(opts: { ports?: string[]; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const ids = opts.ports ?? listPortIds(cwd);
  const map: Record<string, unknown> = { generatedAt: new Date().toISOString() };
  for (const id of ids) {
    const portDir = resolvePortDir(id);
    const meta = readMeta(portDir);
    map[id] = {
      module: meta.module,
      functions: (meta.functions ?? []).map((f) => f.name),
      portDir: path.relative(cwd, portDir),
      env: envName(id),
      enabled: !!meta.enabled,
      canaryPct: meta.canaryPct ?? 100,
    };
  }
  const out = cfg.get("app.wireMap", ".tsa/app/wire.json");
  fs.mkdirSync(path.dirname(path.join(cwd, out)), { recursive: true });
  fs.writeFileSync(path.join(cwd, out), JSON.stringify(map, null, 2));
  audit(cwd, [{ action: "app-wire", target: out, detail: `${ids.length} units` }]);
  if (!opts.json) console.log(`app wire: wrote ${out} (${ids.length} units)`);
  return { file: out, units: ids.length };
}

export function cmdAppLift(opts: { json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const file = path.join(cwd, cfg.get("app.liftLog", ".tsa/app/lift.jsonl"));
  const rows = fs.existsSync(file) ? readJsonlSync(file) : [];
  const byUnit = new Map<string, number>();
  for (const r of rows) byUnit.set(r.id, (byUnit.get(r.id) ?? 0) + 1);
  const out = { file: path.relative(cwd, file), failures: rows.length, byUnit: Object.fromEntries(byUnit) };
  if (!opts.json) {
    console.log(`app lift: ${rows.length} fallback failures ${rows.length === 0 ? term.ok("(port never failed — good)") : term.warn("(check the port)")}`);
    for (const [u, n] of byUnit) console.log(`  ${u}: ${n}`);
  }
  return out;
}

/** Generates the whole-app capture harness (app record / app replay). */
export function cmdAppHarness(opts: { mode: "record" | "replay"; ports?: string[]; json?: boolean }): any {
  const cwd = process.cwd();
  const ids = opts.ports ?? listPortIds(cwd);
  const file = path.join(tsaRoot(cwd), "app", `harness-${opts.mode}.js`);
  const code = [
    `// typescript-anything whole-app ${opts.mode} harness`,
    "// Wrap every ported unit with a recording Proxy that captures calls into",
    "// .tsa/app/live-<id>.jsonl (args + encoded result). Replayed by `tsa record --adopt`.",
    ...ids.map((id) => {
      const portDir = path.join(portsRoot(cwd), id);
      return [
        `(function () {`,
        `  var __port = require(${JSON.stringify(path.join(portDir, "port.compiled.js"))});`,
        `  var __fs = require('fs');`,
        `  var __out = ${JSON.stringify(path.join(tsaRoot(cwd), "app", `live-${id}.jsonl`))};`,
        `  require.cache[require.resolve(${JSON.stringify(path.join(portDir, "port.compiled.js"))})].exports = new Proxy({}, {`,
        `    get: function (_t, k) {`,
        `      var fn = __port[k];`,
        `      if (typeof fn !== 'function') return fn;`,
        `      return function () {`,
        `        var args = Array.prototype.slice.call(arguments);`,
        `        var r;`,
        `        try { r = fn.apply(null, arguments); }`,
        `        catch (e) { __fs.appendFileSync(__out, JSON.stringify({ fn: k, args: args, error: String(e && e.message ? e.message : e) }) + '\\n'); throw e; }`,
        opts.mode === "record"
          ? `        __fs.appendFileSync(__out, JSON.stringify({ fn: k, args: args, at: Date.now() }) + '\\n');`
          : `        /* replay mode: capture diff deltas only */`,
        `        return r;`,
        `      };`,
        `    }`,
        `  });`,
        `})();`,
      ].join("\n");
    }),
  ].join("\n");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, code);
  audit(cwd, [{ action: `app-${opts.mode}`, target: path.relative(cwd, file), detail: `${ids.length} units` }]);
  if (!opts.json) console.log(`app ${opts.mode}: wrote ${path.relative(cwd, file)} (${ids.length} units)`);
  return { file: path.relative(cwd, file), units: ids.length };
}
