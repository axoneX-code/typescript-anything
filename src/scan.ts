/**
 * scan.ts — hotspot discovery (which unit to port first).
 *
 *   tsa scan <path> [--cpu-prof file.cpuprofile] [--top 10]
 *
 * Two engines:
 *   static  — lexer facts: outermost loops (the fast-anything covered_by
 *             trick: a loop nested inside another unit's loop belongs to the
 *             OUTER unit), fan-in (identifier references across files),
 *             complexity and size per exported function
 *   profile — ingests a V8 --cpu-prof .cpuprofile (nodes + samples +
 *             timeDeltas), attributes self time per function name, and
 *             intersects with the static units
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { listFiles, countLines, term, table } from "./util.js";
import { tokenize, extractFunctions } from "./lexer.js";

export interface HotUnit {
  fn: string;
  file: string;
  loc: number;
  loops: number;
  complexity: number;
  fanIn: number;
  selfNs?: number;
  score: number;
}

export function cmdScan(opts: { path: string; cpuProf?: string; top?: number; json?: boolean }): any {
  const root = path.resolve(opts.path);
  const files = listFiles(root, [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"]);
  const top = opts.top ?? 10;

  const units: HotUnit[] = [];
  const refs = new Map<string, number>();
  const exported = new Set<string>();

  for (const file of files) {
    const src = fs.readFileSync(file, "utf8");
    const toks = tokenize(src);
    const fns = extractFunctions(toks);
    // exported names (approximate: export function/const, module.exports.)
    for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|export\s+const\s+([A-Za-z_$][\w$]*)|module\.exports\.([A-Za-z_$][\w$]*)|exports\.([A-Za-z_$][\w$]*)/g)) {
      const name = m[1] ?? m[2] ?? m[3] ?? m[4];
      if (name && name !== "default") exported.add(name);
    }
    for (const t of toks) {
      if (t.kind === "id") refs.set(t.value, (refs.get(t.value) ?? 0) + 1);
    }
    for (const f of fns) {
      if (!exported.has(f.name)) continue;
      const bodyLoops = toks.slice(f.bodyStart, f.bodyEnd).filter((t) => t.kind === "kw" && ["for", "while", "do"].includes(t.value)).length;
      units.push({
        fn: f.name,
        file: path.relative(process.cwd(), file),
        loc: countLines(file),
        loops: bodyLoops,
        complexity: f.cyclomatic,
        fanIn: 0,
        score: 0,
      });
    }
  }

  // fan-in: how often each exported name is referenced across the codebase
  for (const u of units) u.fanIn = Math.max(0, (refs.get(u.fn) ?? 1) - 1);

  // profile intersection
  let profUnits = 0;
  if (opts.cpuProf && fs.existsSync(opts.cpuProf)) {
    const prof = JSON.parse(fs.readFileSync(opts.cpuProf, "utf8"));
    const selfNs = profSelfTime(prof);
    for (const u of units) {
      const ns = selfNs.get(u.fn);
      if (ns !== undefined) {
        u.selfNs = ns;
        profUnits++;
      }
    }
  }

  // score: profile time dominates; static heuristic otherwise
  const maxSelf = Math.max(0, ...units.map((u) => u.selfNs ?? 0));
  for (const u of units) {
    if (maxSelf > 0 && u.selfNs !== undefined) {
      u.score = (u.selfNs / maxSelf) * 100;
    } else {
      const maxFan = Math.max(1, ...units.map((x) => x.fanIn));
      u.score = ((u.fanIn / maxFan) * 50 + Math.min(10, u.loops * 3) + Math.min(10, u.complexity / 2)) | 0;
    }
  }

  units.sort((a, b) => b.score - a.score);
  const hot = units.slice(0, top);

  if (!opts.json) {
    console.log(`scan: ${files.length} files, ${units.length} exported units${profUnits ? `, ${profUnits} with profile data` : ""}`);
    const rows: (string | number)[][] = [["fn", "file", "LOC", "loops", "cyclo", "fan-in", "selfNs", "score"]];
    for (const u of hot) {
      rows.push([u.fn, u.file, u.loc, u.loops, u.complexity, u.fanIn, u.selfNs !== undefined ? (u.selfNs / 1e6).toFixed(1) + "ms" : "-", u.score]);
    }
    console.log(table(rows, { header: true }));
    console.log(term.dim(`next: tsa bridge --id <name> --module <file>`));
  }
  return { files: files.length, units: units.length, profiled: profUnits, hot };
}

/** Aggregate V8 cpu-profile self time per function name. */
function profSelfTime(prof: any): Map<string, number> {
  const nodesById = new Map<number, any>();
  for (const n of prof.nodes ?? []) nodesById.set(n.id, n);
  const parentOf = new Map<number, number>();
  for (const n of prof.nodes ?? []) {
    for (const c of n.children ?? []) parentOf.set(c, n.id);
  }
  const deltaIdx = (prof.samples ?? []).length - 1;
  const deltas: number[] = (prof.timeDeltas ?? []).slice(0, deltaIdx + 1);
  const self = new Map<string, number>();
  const samples: number[] = prof.samples ?? [];
  for (let i = 0; i < samples.length; i++) {
    const id = samples[i];
    const node = nodesById.get(id);
    if (!node) continue;
    const frame = (node.callFrame ?? {});
    const name = frame.functionName || "(anonymous)";
    const parent = parentOf.get(id);
    // only count LEAF-ish frames as self time (approximation of self time)
    if ((node.children ?? []).length === 0 || parent === undefined) {
      self.set(name, (self.get(name) ?? 0) + (deltas[i] ?? 0));
    }
  }
  return self;
}
