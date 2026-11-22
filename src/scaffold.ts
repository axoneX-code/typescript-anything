/**
 * bridge: scaffold a port directory for a unit.
 *
 *   tsa bridge --id <name> --module <original.js> [--functions f1,f2]
 *
 * Creates .tsa/ports/<id>/ with port.ts stubs, meta.json, TASK.md,
 * .gitignore (like fast-anything's "commit the port, skip the rest").
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Meta, portsRoot, writeMeta, writeJsonl } from "./util.js";
import { buildTaskMd } from "./taskmd.js";

const GITIGNORE = [
  "# typescript-anything: commit port.ts (your TypeScript port); skip the rest",
  "port.compiled.js",
  "inputs.jsonl",
  "recorded.jsonl",
  "results.jsonl",
  "bench-orig.json",
  "bench-port.json",
  "diff.json",
  "diff-history.jsonl",
  "probe-inputs.jsonl",
  "probe-out.jsonl",
  "*.log",
].join("\n");

function detectExports(modulePath: string): { name: string; arity: number }[] {
  const script = `
    (async () => {
      const mod = await import(${JSON.stringify(pathToFileURL(path.resolve(modulePath)).href)});
      const merged = mod && mod.default !== undefined && typeof mod.default === "object"
        ? Object.assign({}, mod.default, mod) : mod;
      const out = [];
      for (const k of Object.keys(merged)) {
        if (typeof merged[k] === "function" && k !== "default") out.push({ name: k, arity: merged[k].length });
      }
      console.log(JSON.stringify(out));
    })().catch((e) => { console.error(String(e && e.message ? e.message : e)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    encoding: "utf8",
    timeout: 30_000,
  });
  if (r.status !== 0) {
    throw new Error(`could not load module ${modulePath}: ${r.stderr}`);
  }
  return JSON.parse(r.stdout.trim());
}

export function cmdBridge(opts: { id: string; module: string; functions?: string[]; json?: boolean }): any {
  const absModule = path.resolve(opts.module);
  if (!fs.existsSync(absModule)) throw new Error(`module not found: ${absModule}`);

  let fns: { name: string; arity: number }[];
  if (opts.functions && opts.functions.length > 0) {
    // "name" or "name:arity" — arity defaults to 0
    fns = opts.functions.map((spec) => {
      const [name, arityStr] = spec.split(":");
      return { name, arity: arityStr !== undefined ? Number(arityStr) : 0 };
    });
  } else {
    fns = detectExports(absModule);
  }
  if (fns.length === 0) throw new Error(`no function exports found in ${absModule}`);

  const portDir = path.join(portsRoot(), opts.id);
  fs.mkdirSync(portDir, { recursive: true });

  const stubs = fns
    .map(
      (f) => `
export function ${f.name}(...args: unknown[]): unknown {
  // TODO: port ${f.name} to TypeScript (see TASK.md)
  throw new Error("not implemented: ${f.name}");
}
`
    )
    .join("\n");

  const meta: Meta = {
    id: opts.id,
    unit: path.basename(absModule),
    module: absModule,
    lang: "js",
    functions: fns,
    createdAt: new Date().toISOString(),
    version: 1,
  };

  fs.writeFileSync(path.join(portDir, "port.ts"), `// typescript-anything port of ${absModule}\n// Only edit this file. Verify with: tsa diff ${opts.id}\n${stubs}`);
  fs.writeFileSync(path.join(portDir, ".gitignore"), GITIGNORE + "\n");
  writeJsonl(path.join(portDir, "cases.jsonl"), []);
  writeMeta(portDir, meta);
  fs.writeFileSync(path.join(portDir, "TASK.md"), buildTaskMd(meta, []));

  const result = { portDir, functions: fns.map((f) => f.name), task: path.join(portDir, "TASK.md") };
  if (!opts.json) {
    console.log(`bridge: port ready at ${path.relative(process.cwd(), portDir)}`);
    console.log(`  functions: ${fns.map((f) => `${f.name}/${f.arity}`).join(", ")}`);
    console.log(`  next: tsa record ${opts.id}  (record the original's real behavior)`);
  }
  return result;
}
