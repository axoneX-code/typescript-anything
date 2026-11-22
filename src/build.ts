/**
 * build.ts — compile + typecheck the port.
 *
 *   tsa build <id> [--typecheck]
 *
 * Transpile (typescript package, CommonJS, always required for replay) and
 * optionally full typecheck (tsc --noEmit). Emits port.compiled.js next to
 * port.ts and reports byte size + duration. Detects node-native type
 * stripping (process.features.typescript) for direct-TS runnability.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePortDir, compilePort, execOut, term } from "./util.js";
import { audit } from "./stateaudit.js";

export function cmdBuild(opts: { port: string; typecheck?: boolean; json?: boolean }): any {
  const cwd = process.cwd();
  const portDir = resolvePortDir(opts.port);
  const t0 = Date.now();
  const jsPath = compilePort(portDir); // throws on syntax errors
  const bytes = fs.statSync(jsPath).size;

  let typecheck: { ok: boolean; errors: string[] } | undefined;
  if (opts.typecheck) {
    // candidate tsc locations: the workspace's, then the TOOL's own bundled copy
    const candidates = [
      path.join(cwd, "node_modules", "typescript", "lib", "tsc.js"),
      path.join(__dirname, "..", "node_modules", "typescript", "lib", "tsc.js"),
    ];
    const tscJs = candidates.find((c) => fs.existsSync(c));
    const out = tscJs
      ? execOut(process.execPath, [tscJs, "--noEmit", "--target", "ES2022", "--module", "commonjs", "--esModuleInterop", "--skipLibCheck", path.join(portDir, "port.ts")])
      : execOut("tsc", ["--noEmit", path.join(portDir, "port.ts")]);
    const errors = (out.stdout + out.stderr)
      .split("\n")
      .filter((l) => l.includes("error TS"))
      .slice(0, 20);
    typecheck = { ok: out.ok && errors.length === 0, errors };
  }

  const stripNative = (process as any).features?.typescript;
  const ms = Date.now() - t0;
  audit(cwd, [{ action: "build", target: path.basename(portDir), detail: `compiled ${bytes}B in ${ms}ms${typecheck ? (typecheck.ok ? ", typecheck clean" : ", typecheck FAILED") : ""}` }]);

  const out = {
    port: path.basename(portDir),
    js: path.relative(cwd, jsPath),
    bytes,
    ms,
    typecheck,
    nativeTsRun: stripNative ? String(stripNative) : false,
  };
  if (!opts.json) {
    console.log(`build: ${out.js} (${bytes} bytes, ${ms}ms)${stripNative ? term.dim(" — node can run .ts natively here") : ""}`);
    if (typecheck) {
      console.log(`  typecheck: ${typecheck.ok ? term.ok("PASS") : term.err("FAIL")}`);
      for (const e of typecheck.errors.slice(0, 10)) console.log(`    ${e}`);
    }
  }
  if (typecheck && !typecheck.ok && !opts.json) process.exitCode = 1;
  return out;
}
