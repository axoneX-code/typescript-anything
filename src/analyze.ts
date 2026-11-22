/**
 * analyze: static scan of a JS/TS file or directory for portable function
 * units — now with lexer-backed facts (complexity, loops, nesting) and the
 * hotspot heuristics. For hot paths, pair with `tsa scan --cpu-prof`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { countLines, listFiles, table } from "./util.js";
import { tokenize, extractFunctions } from "./lexer.js";
import { loadConfigLegacy } from "./config.js";

const PATTERNS: RegExp[] = [
  /export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g,
  /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g,
  /module\.exports\.([A-Za-z_$][\w$]*)\s*=/g,
  /exports\.([A-Za-z_$][\w$]*)\s*=/g,
];

/** `module.exports = { a, b: fn, c }` shorthand — very common in real code. */
const OBJECT_EXPORT = /module\.exports\s*=\s*\{([^}]*)\}/g;

export function cmdAnalyze(opts: { path: string; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const root = path.resolve(opts.path);
  const files = fs.existsSync(root) && fs.statSync(root).isFile()
    ? [root]
    : listFiles(root, [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"], cfg.get("analyze.skip", ["node_modules", ".git", ".tsa", "dist", "target", "__pycache__", ".fast", ".claude-plugin", "skills"] as string[])).slice(0, cfg.get("analyze.maxFiles", 5000));

  if (files.length === 0 && !fs.existsSync(root)) throw new Error(`path not found: ${root}`);

  const units: { fn: string; file: string; loc: number; async?: boolean; loops: number; complexity: number; params: number; hot?: boolean }[] = [];
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    for (const p of PATTERNS) {
      p.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = p.exec(text)) !== null) {
        if (m[1] === "default") continue;
        if (!units.some((u) => u.fn === m![1] && u.file === f)) {
          units.push({ fn: m[1], file: path.relative(cwd, f), loc: countLines(f), loops: 0, complexity: 0, params: 0 });
        }
      }
    }
    OBJECT_EXPORT.lastIndex = 0;
    let om: RegExpExecArray | null;
    while ((om = OBJECT_EXPORT.exec(text)) !== null) {
      for (const rawName of om[1].split(",")) {
        const cleaned = rawName.replace(/:[^,]*/g, "").replace(/=.*$/, "").trim();
        const name = cleaned.split(":")[0].trim();
        if (!/^[A-Za-z_$][\w$]*$/.test(name)) continue;
        if (name === "default") continue;
        if (!units.some((u) => u.fn === name && u.file === f)) {
          units.push({ fn: name, file: path.relative(cwd, f), loc: countLines(f), loops: 0, complexity: 0, params: 0 });
        }
      }
    }
    // lexer facts fill in complexity/loops/params for those units
    try {
      const toks = tokenize(text);
      const fns = extractFunctions(toks);
      for (const u of units.filter((x) => x.file === path.relative(cwd, f))) {
        const facts = fns.find((x) => x.name === u.fn);
        if (!facts) continue;
        u.async = facts.async;
        u.loops = toks.slice(facts.bodyStart, facts.bodyEnd).filter((t) => t.kind === "kw" && ["for", "while", "do"].includes(t.value)).length;
        u.complexity = facts.cyclomatic;
        u.params = facts.params;
        u.hot = u.loops > 0 && u.complexity >= 3;
      }
    } catch {
      /* tokenizer hiccup — static facts stay */
    }
  }

  if (!opts.json) {
    console.log(`analyze: ${files.length} files, ${units.length} exported units (lexer facts: complexity/loops/params)`);
    const rows: (string | number)[][] = [["fn", "file", "LOC", "loops", "cyclo", "params"]];
    for (const u of units.slice(0, 40)) {
      rows.push([u.fn, u.file, u.loc, u.loops, u.complexity, u.params]);
    }
    if (rows.length > 1) console.log(table(rows, { header: true }));
    if (units.length > 40) console.log(`  ... ${units.length - 40} more`);
    console.log(`next: tsa scan ${opts.path} for hotspots, or tsa bridge --id <name> --module <file>`);
  }
  return { files: files.length, units };
}
