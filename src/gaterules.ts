/**
 * gaterules.ts -- the GATE_RULES registry behind `tsa gate`.
 *
 * 40 definition-of-done rules in eight categories:
 *   correctness (9)  compile, typecheck, API surface, case volume, diff
 *   hygiene    (7)   no TODO / eval / console / exit / fs / dynamic require / denied imports
 *   api        (2)   naming convention, export hygiene
 *   size       (6)   LOC budget, complexity, fn length, nesting, params, any
 *   perf      (3)   bench presence, no regression, deterministic replay
 *   security   (2)   secrets scan, prototype pollution
 *   ops        (7)   workspace files (license, readme, changelog, package.json)
 *   integrity  (4)   markers, kill switch, reproducible build, evidence
 *
 * Gates are READ-ONLY: no printing, no process.exit, no writes except the
 * standard port.compiled.js artifact produced by util.compilePort. Every
 * rule returns a GateResult and never throws. Thresholds come from the
 * merged config accessor (ctx.accessor.get("gate.<rule>.<knob>", default)),
 * so every limit is overridable per-project.
 */

import type { GateCtx, GateResult, GateRule } from "./contracts.js";
import { compilePort, ellipsis, fnv1a32, sha256File } from "./util.js";
import { fileFacts } from "./lexer.js";
import * as fs from "node:fs";
import * as path from "node:path";

// ---------------------------------------------------------------------------
// Helpers (module-local; nothing here throws)
// ---------------------------------------------------------------------------

/** Error text of an unknown thrown value. */
function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Read port.ts from the port directory; undefined when absent. */
function portSource(ctx: GateCtx): string | undefined {
  return ctx.readText(path.join(ctx.portDir, "port.ts"));
}

/** Manifest function names (empty when meta carries none). */
function metaFnNames(ctx: GateCtx): string[] {
  return (ctx.meta.functions ?? []).map((f) => f.name);
}

/** 1-based line numbers whose text matches re (re must be non-global). */
function hitLines(src: string, re: RegExp): number[] {
  const hits: number[] = [];
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (re.test(lines[i])) hits.push(i + 1);
  }
  return hits;
}

/** Total match count of a global regex. */
function countMatches(src: string, re: RegExp): number {
  const m = src.match(re);
  return m === null ? 0 : m.length;
}

/** Line numbers as capped details (max 10 lines shown). */
function lineDetails(hits: number[]): string[] | undefined {
  if (hits.length === 0) return undefined;
  const cap = hits.slice(0, 10);
  const extra = hits.length > 10 ? ` (+${hits.length - 10} more)` : "";
  return [`port.ts lines ${cap.join(", ")}${extra}`];
}

/** Shared failure result when port.ts is absent. */
function noPortResult(): GateResult {
  return { passed: false, metric: "port.ts not found", fix: "create port.ts in the port directory" };
}

/** Shared failure result when no diff summary is available. */
function noDiffResult(): GateResult {
  return { passed: false, metric: "no diff summary", fix: "run tsa diff before gating" };
}

/** Parse a small JSONL payload (blank and // or # prefixed lines skipped). */
function jsonlRows(text: string): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (t === "" || t.startsWith("//") || t.startsWith("#")) continue;
    try {
      rows.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // malformed lines are skipped; the evidence rule counts parseable rows
    }
  }
  return rows;
}

/** package.json read through ctx.readText, parsed defensively. */
function readPackageJson(ctx: GateCtx): { status: "missing" | "invalid" | "ok"; pkg?: Record<string, unknown>; error?: string } {
  const txt = ctx.readText("package.json");
  if (txt === undefined) return { status: "missing" };
  try {
    const parsed: unknown = JSON.parse(txt);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { status: "invalid", error: "package.json is not a JSON object" };
    }
    return { status: "ok", pkg: parsed as Record<string, unknown> };
  } catch (e) {
    return { status: "invalid", error: errText(e) };
  }
}

/** Runtime dependency names from a parsed package.json (empty when absent). */
function dependencyNames(pkg: Record<string, unknown>): string[] {
  const deps = pkg.dependencies;
  if (deps === null || deps === undefined || typeof deps !== "object" || Array.isArray(deps)) return [];
  return Object.keys(deps as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

export const GATE_RULES: GateRule[] = [
  // -------------------------------------------------------------------------
  // correctness
  // -------------------------------------------------------------------------

  {
    id: "compile-transpile",
    name: "port.ts transpiles",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "The port must transpile to CommonJS JavaScript with the project-local TypeScript.",
    run(ctx) {
      try {
        compilePort(ctx.portDir);
        return { passed: true, metric: "port.ts transpiles" };
      } catch (e) {
        return {
          passed: false,
          metric: "transpile failed",
          details: [ellipsis(errText(e), 300)],
          fix: "fix the TypeScript syntax in port.ts until it transpiles",
        };
      }
    },
  },

  {
    id: "compile-tsc",
    name: "port.ts typechecks",
    category: "correctness",
    severity: "warn",
    defaultOn: true,
    docs: "port.ts is typechecked with the project-local tsc; ports may type loosely, so this is advisory.",
    run(ctx) {
      const portTs = path.join(ctx.portDir, "port.ts");
      const flags = [
        "--noEmit",
        "--strict",
        "false",
        "--target",
        "ES2022",
        "--module",
        "commonjs",
        "--esModuleInterop",
        "--skipLibCheck",
        portTs,
      ];
      const tscCandidates = [
        path.join(ctx.cwd, "node_modules", "typescript", "lib", "tsc.js"),
        path.join(__dirname, "..", "node_modules", "typescript", "lib", "tsc.js"),
      ];
      const tscJs = tscCandidates.find((c) => fs.existsSync(c));
      let cmd: string;
      let args: string[];
      if (tscJs) {
        cmd = process.execPath;
        args = [tscJs, ...flags];
      } else {
        cmd = "tsc";
        args = flags;
      }
      const r = ctx.exec(cmd, args, { timeoutMs: 120000 });
      const combined = r.stdout + "\n" + r.stderr;
      const totalErrs = (combined.match(/error TS/g) ?? []).length;
      const passed = r.code === 0 && totalErrs === 0;
      const detailLines = combined
        .split("\n")
        .filter((l) => l.includes("error TS"))
        .slice(0, 10)
        .map((l) => ellipsis(l.trim(), 160));
      if (!passed && detailLines.length === 0) {
        detailLines.push(ellipsis((r.stderr || r.stdout).trim(), 160));
      }
      return {
        passed,
        metric: `${totalErrs} type errors (exit ${r.code})`,
        expected: "0 type errors",
        actual: `${totalErrs} type errors`,
        details: detailLines.length > 0 ? detailLines : undefined,
        fix: passed
          ? undefined
          : "fix the reported type errors in port.ts (or install typescript locally: npm i -D typescript)",
      };
    },
  },

  {
    id: "api-complete",
    name: "manifest API fully exported",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "Every function named in the manifest must be exported as a function by the compiled port.",
    run(ctx) {
      const fns = metaFnNames(ctx);
      let jsPath: string;
      try {
        jsPath = compilePort(ctx.portDir);
      } catch (e) {
        return {
          passed: false,
          metric: "skipped (compile failed)",
          details: [ellipsis(errText(e), 200)],
          fix: "fix the compile-transpile gate first",
        };
      }
      let port: Record<string, unknown>;
      try {
        // This file compiles to CommonJS, so require() of the emitted artifact is safe here.
        port = require(fs.realpathSync(jsPath)) as Record<string, unknown>;
      } catch (e) {
        return {
          passed: false,
          metric: "port.compiled.js failed to load",
          details: [ellipsis(errText(e), 200)],
          fix: "make port.ts safe to import: no top-level throws or missing modules",
        };
      }
      const missing = fns.filter((n) => typeof port[n] !== "function");
      return {
        passed: missing.length === 0,
        metric: `${fns.length - missing.length}/${fns.length} manifest functions exported`,
        expected: `${fns.length} exported`,
        actual: `${fns.length - missing.length} exported`,
        details: missing.length > 0 ? [`missing: ${missing.join(", ")}`] : undefined,
        fix: missing.length > 0 ? `export ${missing.join(", ")} from port.ts` : undefined,
      };
    },
  },

  {
    id: "cases-minimum",
    name: "minimum recorded cases",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "A port is only provable against a minimum volume of recorded behavior.",
    run(ctx) {
      const min = ctx.accessor.get("gate.cases-minimum.min", 20);
      const n = ctx.casesCount;
      return {
        passed: n >= min,
        metric: `${n} cases vs min ${min}`,
        expected: `>= ${min} cases`,
        actual: `${n} cases`,
        fix: n >= min ? undefined : "record more real-input cases with tsa record before gating",
      };
    },
  },

  {
    id: "cases-per-fn",
    name: "every function has a proven case",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "A manifest function with zero successful recordings is unprovable and fails the gate.",
    run(ctx) {
      const fns = metaFnNames(ctx);
      const unproven = fns.filter((n) => (ctx.okCases[n] ?? 0) < 1);
      return {
        passed: unproven.length === 0,
        metric: `${fns.length - unproven.length}/${fns.length} functions with at least one ok case`,
        expected: `${fns.length} proven`,
        actual: `${fns.length - unproven.length} proven`,
        details: unproven.length > 0 ? [`no ok case for: ${unproven.join(", ")}`] : undefined,
        fix: unproven.length > 0
          ? "record inputs that call these functions successfully; zero ok recordings means unprovable"
          : undefined,
      };
    },
  },

  {
    id: "behavior-diff",
    name: "recorded behavior matches",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "Every recorded case must replay identically through the port (no failures, no missing, no stale knowns).",
    run(ctx) {
      const d = ctx.diff;
      if (d === null) return noDiffResult();
      const passed = d.failed === 0 && d.missing === 0 && d.staleKnown === 0 && d.total > 0;
      const details: string[] = [];
      if (d.failed > 0) details.push(`${d.failed} failing case(s)`);
      if (d.missing > 0) details.push(`${d.missing} missing case(s)`);
      if (d.staleKnown > 0) details.push(`${d.staleKnown} stale known-diff(s)`);
      if (d.total === 0) details.push("no cases replayed");
      return {
        passed,
        metric: `${d.passed}/${d.total} cases matched`,
        expected: "all cases match",
        actual: `${d.passed}/${d.total} matched, ${d.failed} failed, ${d.missing} missing`,
        details: details.length > 0 ? details : undefined,
        fix: passed ? undefined : "run tsa diff and fix mismatches until every recorded case replays identically",
      };
    },
  },

  {
    id: "known-diffs-clean",
    name: "known-diff ledger is clean",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "Known-diff ledger entries that no longer excuse any observed diff must be pruned.",
    run(ctx) {
      const d = ctx.diff;
      if (d === null) return noDiffResult();
      return {
        passed: d.staleKnown === 0,
        metric: `${d.staleKnown} stale known-diffs`,
        expected: "0 stale known-diffs",
        actual: `${d.staleKnown} stale known-diffs`,
        fix: d.staleKnown === 0 ? undefined : "delete known.jsonl entries that no longer excuse a diff",
      };
    },
  },

  {
    id: "no-stall",
    name: "diff progress is not stalled",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "Three diff attempts with no improvement means the porting approach is stuck.",
    run(ctx) {
      const d = ctx.diff;
      if (d === null) return noDiffResult();
      return {
        passed: !d.stalled,
        metric: d.stalled ? "stalled after repeated attempts" : "not stalled",
        fix: d.stalled
          ? "change the approach: rewrite the port strategy instead of re-running diff unchanged"
          : undefined,
      };
    },
  },

  {
    id: "fresh-recording",
    name: "recording fingerprint is fresh",
    category: "correctness",
    severity: "error",
    defaultOn: true,
    docs: "The original sources must not have changed since the recording was made.",
    run(ctx) {
      const fresh = !ctx.staleRecording;
      return {
        passed: fresh,
        metric: fresh ? "fingerprint matches" : "original changed since record",
        fix: fresh ? undefined : "re-run tsa record; the original sources changed after the recording",
      };
    },
  },

  // -------------------------------------------------------------------------
  // hygiene
  // -------------------------------------------------------------------------

  {
    id: "no-todo",
    name: "no unfinished-work markers",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "TODO / FIXME / HACK / XXX markers mean the port is not finished.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = hitLines(src, /\b(?:TODO|FIXME|HACK|XXX)\b/i);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no TODO markers" : `${hits.length} marker lines`,
        expected: "0 markers",
        actual: `${hits.length} markers`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "finish the port: grep TODO/FIXME/HACK/XXX in port.ts",
      };
    },
  },

  {
    id: "no-eval",
    name: "no eval / Function constructor",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "eval and the Function constructor defeat replay and every static check in the toolchain.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = hitLines(src, /\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(/);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no eval / Function constructor" : `${hits.length} dynamic-code calls`,
        expected: "0 eval / Function calls",
        actual: `${hits.length} calls`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "replace eval / new Function with explicit logic in port.ts",
      };
    },
  },

  {
    id: "no-console",
    name: "no console output",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "Ports must be pure functions; console output belongs to the application, not the port.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const max = ctx.accessor.get("gate.no-console.max", 0);
      const hits = hitLines(src, /\bconsole\./);
      return {
        passed: hits.length <= max,
        metric: hits.length === 0 ? "no console output" : `${hits.length} console references (allowance ${max})`,
        expected: `<= ${max} console references`,
        actual: `${hits.length} console references`,
        details: lineDetails(hits),
        fix: hits.length <= max ? undefined : "strip console logging from port.ts or raise gate.no-console.max",
      };
    },
  },

  {
    id: "no-process-exit",
    name: "no process.exit",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "A port must never terminate the host process.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = hitLines(src, /\bprocess\.exit\b/);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no process.exit" : `${hits.length} process.exit calls`,
        expected: "0 process.exit calls",
        actual: `${hits.length} calls`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "return a result instead of exiting; the host owns process lifetime",
      };
    },
  },

  {
    id: "no-sync-fs",
    name: "no filesystem IO",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "Ports are pure functions; filesystem IO (sync or via require) belongs to the application.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = hitLines(src, /require\s*\(\s*["'](?:node:)?fs["']\s*\)|\bfs\.[A-Za-z_$][A-Za-z0-9_$]*Sync\s*\(/);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no filesystem IO" : `${hits.length} sync-fs uses`,
        expected: "0 sync-fs uses",
        actual: `${hits.length} uses`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "move file reads/writes into the app; the port takes values, not paths",
      };
    },
  },

  {
    id: "no-dynamic-require",
    name: "no dynamic require",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "require() must only receive string literals so the port stays statically analyzable.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = hitLines(src, /require\s*\(\s*[^"'\s)]/);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no dynamic require" : `${hits.length} non-literal require calls`,
        expected: "0 non-literal require calls",
        actual: `${hits.length} calls`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "require only literal module paths (or drop require from the port entirely)",
      };
    },
  },

  {
    id: "forbidden-imports",
    name: "no denied module imports",
    category: "hygiene",
    severity: "error",
    defaultOn: true,
    docs: "port.ts must not import IO or network modules from the deny list.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const deny = ctx.accessor.get("gate.forbidden-imports.deny", [
        "node:fs",
        "fs",
        "node:child_process",
        "child_process",
        "node:net",
        "net",
        "node:dns",
        "dns",
        "node:fs/promises",
      ]);
      const specs: string[] = [];
      for (const m of src.matchAll(/(?:import|export)\s[\s\S]*?from\s*["']([^"']+)["']/g)) specs.push(m[1]);
      for (const m of src.matchAll(/require\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1]);
      for (const m of src.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g)) specs.push(m[1]);
      for (const m of src.matchAll(/import\s+["']([^"']+)["']/g)) specs.push(m[1]);
      const unique = Array.from(new Set(specs));
      const banned = unique.filter((s) => deny.includes(s));
      return {
        passed: banned.length === 0,
        metric: banned.length === 0 ? `${unique.length} imports, none denied` : `${banned.length} denied imports`,
        expected: "no denied module specifiers",
        actual: banned.length === 0 ? "clean" : banned.join(", "),
        details: banned.length > 0 ? [`denied: ${banned.join(", ")}`] : undefined,
        fix: banned.length === 0 ? undefined : "remove IO/network imports from port.ts; the port must stay pure",
      };
    },
  },

  // -------------------------------------------------------------------------
  // api
  // -------------------------------------------------------------------------

  {
    id: "naming-convention",
    name: "camelCase function names",
    category: "api",
    severity: "warn",
    defaultOn: true,
    docs: "Manifest function names should match camelCase so the ported API matches JS conventions.",
    run(ctx) {
      const names = metaFnNames(ctx);
      const bad = names.filter((n) => !/^[a-z][A-Za-z0-9_$]*$/.test(n));
      return {
        passed: bad.length === 0,
        metric: `${names.length - bad.length}/${names.length} names camelCase`,
        expected: `${names.length} camelCase`,
        actual: `${names.length - bad.length} camelCase`,
        details: bad.length > 0 ? [`non-camelCase: ${bad.join(", ")}`] : undefined,
        fix: bad.length === 0 ? undefined : "rename to camelCase (or fix the manifest) so the exported API is idiomatic",
      };
    },
  },

  {
    id: "dead-exports",
    name: "no exports beyond the manifest",
    category: "api",
    severity: "warn",
    defaultOn: true,
    docs: "The port should not export functions that the manifest does not declare.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const manifest = new Set(metaFnNames(ctx));
      const exported: string[] = [];
      for (const m of src.matchAll(/export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/g)) exported.push(m[1]);
      for (const m of src.matchAll(/exports\.([A-Za-z_$][A-Za-z0-9_$]*)/g)) exported.push(m[1]);
      const unique = Array.from(new Set(exported));
      const dead = unique.filter((n) => n !== "default" && !manifest.has(n));
      return {
        passed: dead.length === 0,
        metric: `${unique.length} exports vs ${manifest.size} manifest functions`,
        expected: `only the ${manifest.size} manifest functions`,
        actual: dead.length === 0 ? "exact match" : `${dead.length} extra export(s)`,
        details: dead.length > 0 ? [`not in manifest: ${ellipsis(dead.join(", "), 200)}`] : undefined,
        fix: dead.length === 0 ? undefined : "delete unused exports or add them to the manifest deliberately",
      };
    },
  },

  // -------------------------------------------------------------------------
  // size
  // -------------------------------------------------------------------------

  {
    id: "size-gate",
    name: "port LOC within budget",
    category: "size",
    severity: "error",
    defaultOn: true,
    docs: "Port LOC must stay within a growth factor of the original plus a small allowance.",
    run(ctx) {
      const growth = ctx.accessor.get("gate.size.maxGrowth", 3);
      const allowance = ctx.accessor.get("gate.size.allowance", 50);
      const limit = growth * ctx.sourceLoc + allowance;
      const passed = ctx.portLoc <= limit;
      return {
        passed,
        metric: `${ctx.portLoc} port LOC vs ${limit}`,
        expected: `<= ${limit} LOC (${growth}x ${ctx.sourceLoc} + ${allowance})`,
        actual: `${ctx.portLoc} LOC`,
        fix: passed ? undefined : "the port is bloated: split helpers, drop dead code, shrink the rewrite",
      };
    },
  },

  {
    id: "cyclomatic-max",
    name: "cyclomatic complexity within limit",
    category: "size",
    severity: "warn",
    defaultOn: true,
    docs: "No function in port.ts may exceed the configured cyclomatic complexity limit.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const facts = fileFacts(src);
      const max = ctx.accessor.get("gate.cyclomatic-max.max", 15);
      return {
        passed: facts.maxCyclomatic <= max,
        metric: `max cyclomatic ${facts.maxCyclomatic} (limit ${max})`,
        expected: `<= ${max}`,
        actual: `${facts.maxCyclomatic}`,
        fix: facts.maxCyclomatic <= max ? undefined : "split the hottest function into smaller helpers",
      };
    },
  },

  {
    id: "fn-length-max",
    name: "function length within limit",
    category: "size",
    severity: "warn",
    defaultOn: true,
    docs: "No function body in port.ts may exceed the configured line span.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const facts = fileFacts(src);
      const max = ctx.accessor.get("gate.fn-length-max.max", 120);
      return {
        passed: facts.maxFnLines <= max,
        metric: `max function length ${facts.maxFnLines} lines (limit ${max})`,
        expected: `<= ${max} lines`,
        actual: `${facts.maxFnLines} lines`,
        fix: facts.maxFnLines <= max ? undefined : "extract sub-functions; giant bodies hide bugs",
      };
    },
  },

  {
    id: "nesting-depth-max",
    name: "nesting depth within limit",
    category: "size",
    severity: "warn",
    defaultOn: true,
    docs: "No function body in port.ts may nest deeper than the configured limit.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const facts = fileFacts(src);
      const max = ctx.accessor.get("gate.nesting-depth-max.max", 6);
      return {
        passed: facts.maxNesting <= max,
        metric: `max nesting ${facts.maxNesting} (limit ${max})`,
        expected: `<= ${max}`,
        actual: `${facts.maxNesting}`,
        fix: facts.maxNesting <= max ? undefined : "flatten with early returns or guard clauses",
      };
    },
  },

  {
    id: "params-max",
    name: "parameter count within limit",
    category: "size",
    severity: "warn",
    defaultOn: true,
    docs: "No function in port.ts may take more parameters than the configured limit.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const facts = fileFacts(src);
      const max = ctx.accessor.get("gate.params-max.max", 7);
      return {
        passed: facts.maxParams <= max,
        metric: `max params ${facts.maxParams} (limit ${max})`,
        expected: `<= ${max} params`,
        actual: `${facts.maxParams} params`,
        fix: facts.maxParams <= max ? undefined : "group parameters into a single options object",
      };
    },
  },

  {
    id: "no-any-abuse",
    name: "any usage within limit",
    category: "size",
    severity: "warn",
    defaultOn: true,
    docs: "Explicit any annotations in port.ts must stay under the configured limit.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const max = ctx.accessor.get("gate.no-any-abuse.max", 5);
      const count =
        countMatches(src, /:\s*any\b/g) + countMatches(src, /\bas\s+any\b/g) + countMatches(src, /<any>/g);
      return {
        passed: count <= max,
        metric: `${count} any usages (limit ${max})`,
        expected: `<= ${max} any usages`,
        actual: `${count} any usages`,
        fix: count <= max ? undefined : "replace any with precise types; the port should be strongly typed",
      };
    },
  },

  // -------------------------------------------------------------------------
  // perf
  // -------------------------------------------------------------------------

  {
    id: "bench-exists",
    name: "benchmark timings exist",
    category: "perf",
    severity: "warn",
    defaultOn: true,
    docs: "A port should carry benchmark timings before it is trusted with production traffic.",
    run(ctx) {
      const has = ctx.bench !== null;
      return {
        passed: has,
        metric: has ? "bench summary present" : "no bench summary",
        fix: has ? undefined : "run tsa bench to record timings for the port",
      };
    },
  },

  {
    id: "bench-no-regress",
    name: "benchmark shows no regression",
    category: "perf",
    severity: "warn",
    defaultOn: true,
    docs: "The port's geomean speedup against the original must clear the configured floor.",
    run(ctx) {
      const b = ctx.bench;
      if (b === null) {
        return { passed: false, metric: "no bench summary", fix: "run tsa bench before gating" };
      }
      const min = ctx.accessor.get("gate.bench-no-regress.min", 0.9);
      const geo = b.geoSpeedup;
      const passed = geo >= min;
      return {
        passed,
        metric: `${geo.toFixed(2)}x geomean`,
        expected: `>= ${min}x geomean`,
        actual: `${geo.toFixed(2)}x`,
        details: b.fns.length > 0 ? [b.fns.map((f) => `${f.fn}: ${f.speedup.toFixed(2)}x`).join(", ")] : undefined,
        fix: passed ? undefined : "optimize the port until the geomean speedup clears the floor",
      };
    },
  },

  {
    id: "determinism-check",
    name: "deterministic replay (no clock/random)",
    category: "perf",
    severity: "error",
    defaultOn: true,
    docs: "Ports must replay recorded inputs deterministically: no clock reads, no random sources.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const patterns: { label: string; re: RegExp }[] = [
        { label: "Math.random()", re: /\bMath\.random\s*\(/ },
        { label: "Date.now()", re: /\bDate\.now\s*\(/ },
        { label: "new Date()", re: /\bnew\s+Date\s*\(\s*\)/ },
        { label: "process.hrtime", re: /\bprocess\.hrtime\b/ },
        { label: "crypto.randomBytes", re: /\bcrypto\.randomBytes\s*\(/ },
      ];
      const hits: string[] = [];
      for (const p of patterns) {
        const lines = hitLines(src, p.re);
        if (lines.length > 0) {
          hits.push(`${p.label} at line ${lines.slice(0, 3).join(", ")}`);
        }
      }
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no nondeterministic calls" : `${hits.length} nondeterministic constructs`,
        expected: "0 nondeterministic constructs",
        actual: `${hits.length} constructs`,
        details: hits.length > 0 ? hits : undefined,
        fix: hits.length === 0 ? undefined : "remove clock/random calls: ports must replay recorded inputs deterministically",
      };
    },
  },

  // -------------------------------------------------------------------------
  // security
  // -------------------------------------------------------------------------

  {
    id: "secrets-scan",
    name: "no embedded secrets",
    category: "security",
    severity: "error",
    defaultOn: true,
    docs: "Known credential shapes (AWS keys, GitHub tokens, private keys, Stripe live keys) must not be embedded.",
    run(ctx) {
      const patterns: { label: string; re: RegExp }[] = [
        { label: "AWS access key id", re: /AKIA[0-9A-Z]{16}/ },
        { label: "GitHub token", re: /ghp_[A-Za-z0-9]{20,}/ },
        { label: "private key block", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
        { label: "Stripe live secret key", re: /sk_live_[0-9a-zA-Z]{10,}/ },
      ];
      const scanned: { label: string; text: string }[] = [];
      const notes: string[] = [];
      const portSrc = portSource(ctx);
      if (portSrc !== undefined) scanned.push({ label: "port.ts", text: portSrc });
      const mod = ctx.meta.module;
      if (mod) {
        const orig = ctx.readText(mod);
        if (orig !== undefined) scanned.push({ label: mod, text: orig });
        else notes.push(`original module not readable: ${mod}`);
      } else {
        notes.push("meta has no module path");
      }
      if (scanned.length === 0) {
        return {
          passed: false,
          metric: "nothing scanned",
          details: notes.length > 0 ? notes : undefined,
          fix: "create port.ts so both port and original can be scanned for secrets",
        };
      }
      const hits: string[] = [];
      for (const file of scanned) {
        for (const p of patterns) {
          if (p.re.test(file.text)) hits.push(`${file.label}: ${p.label} pattern matched`);
        }
      }
      const details = hits.length > 0 ? hits.slice(0, 10).concat(notes) : notes.length > 0 ? notes : undefined;
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no secret patterns" : `${hits.length} secret-pattern hits`,
        expected: "0 hits",
        actual: `${hits.length} hits`,
        details,
        fix: hits.length === 0 ? undefined : "remove the embedded secret and rotate the exposed credential immediately",
      };
    },
  },

  {
    id: "no-prototype-pollution",
    name: "no prototype pollution",
    category: "security",
    severity: "error",
    defaultOn: true,
    docs: "port.ts must not assign to __proto__ or Object.prototype members.",
    run(ctx) {
      const src = portSource(ctx);
      if (src === undefined) return noPortResult();
      const hits = [
        ...hitLines(src, /__proto__\s*=(?!=)/),
        ...hitLines(src, /Object\.prototype\.\w+\s*=(?!=)/),
      ].sort((a, b) => a - b);
      return {
        passed: hits.length === 0,
        metric: hits.length === 0 ? "no prototype mutation" : `${hits.length} prototype assignments`,
        expected: "0 prototype assignments",
        actual: `${hits.length} assignments`,
        details: lineDetails(hits),
        fix: hits.length === 0 ? undefined : "never mutate shared prototypes; use own properties or Object.create",
      };
    },
  },

  // -------------------------------------------------------------------------
  // ops (workspace files, read relative to ctx.cwd)
  // -------------------------------------------------------------------------

  {
    id: "license-file",
    name: "license file present",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "The workspace should carry a LICENSE (or LICENSE.md / LICENSE.txt) file.",
    run(ctx) {
      const names = ["LICENSE", "LICENSE.md", "LICENSE.txt"];
      const found = names.find((n) => ctx.readText(n) !== undefined);
      return {
        passed: found !== undefined,
        metric: found !== undefined ? `license present (${found})` : "no license file",
        fix: found !== undefined ? undefined : "add a LICENSE file declaring redistribution terms",
      };
    },
  },

  {
    id: "readme-file",
    name: "README present",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "README.md must exist and carry more than a stub (over 200 bytes).",
    run(ctx) {
      const txt = ctx.readText("README.md");
      if (txt === undefined) {
        return { passed: false, metric: "no README.md", fix: "add a README.md that documents the project" };
      }
      const bytes = Buffer.byteLength(txt, "utf8");
      const passed = bytes > 200;
      return {
        passed,
        metric: passed ? `README.md is ${bytes} bytes` : `README.md is only ${bytes} bytes`,
        expected: "> 200 bytes",
        actual: `${bytes} bytes`,
        fix: passed ? undefined : "expand README.md past the stub threshold (200 bytes)",
      };
    },
  },

  {
    id: "changelog-file",
    name: "CHANGELOG present",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "CHANGELOG.md must exist so swaps and reversions are traceable.",
    run(ctx) {
      const has = ctx.readText("CHANGELOG.md") !== undefined;
      return {
        passed: has,
        metric: has ? "CHANGELOG.md present" : "no CHANGELOG.md",
        fix: has ? undefined : "add a CHANGELOG.md and record every port swap in it",
      };
    },
  },

  {
    id: "package-json",
    name: "package.json well-formed",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "package.json must parse and declare name, version and license.",
    run(ctx) {
      const r = readPackageJson(ctx);
      const pkg = r.pkg;
      if (r.status !== "ok" || pkg === undefined) {
        return {
          passed: false,
          metric: r.status === "missing" ? "no package.json" : "package.json does not parse",
          details: r.error !== undefined ? [ellipsis(r.error, 200)] : undefined,
          fix: r.status === "missing" ? "add a package.json to the workspace root" : "fix the JSON syntax in package.json",
        };
      }
      const missing = ["name", "version", "license"].filter((key) => {
        const v = pkg[key];
        if (v === undefined || v === null) return true;
        if (typeof v === "string") return v.trim() === "";
        return false;
      });
      return {
        passed: missing.length === 0,
        metric: missing.length === 0 ? "name, version, license present" : `missing: ${missing.join(", ")}`,
        expected: "name, version, license set",
        actual: missing.length === 0 ? "all present" : `missing ${missing.join(", ")}`,
        details: missing.length > 0 ? [`missing fields: ${missing.join(", ")}`] : undefined,
        fix: missing.length > 0 ? `add ${missing.join(", ")} to package.json` : undefined,
      };
    },
  },

  {
    id: "engines-range",
    name: "engines.node covers runtime",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "package.json should declare engines.node, and the current node major must satisfy its lower bound.",
    run(ctx) {
      const r = readPackageJson(ctx);
      const pkg = r.pkg;
      if (r.status !== "ok" || pkg === undefined) {
        return {
          passed: false,
          metric: r.status === "missing" ? "no package.json" : "package.json does not parse",
          details: r.error !== undefined ? [ellipsis(r.error, 200)] : undefined,
          fix: "add a package.json with an engines.node range",
        };
      }
      const engines = pkg.engines;
      if (engines === null || engines === undefined || typeof engines !== "object" || Array.isArray(engines)) {
        return {
          passed: false,
          metric: "no engines.node range",
          fix: 'declare engines.node (for example ">=18") in package.json',
        };
      }
      const nodeDecl = (engines as Record<string, unknown>).node;
      if (nodeDecl === undefined || nodeDecl === null) {
        return {
          passed: false,
          metric: "no engines.node range",
          fix: 'declare engines.node (for example ">=18") in package.json',
        };
      }
      const range = typeof nodeDecl === "string" ? nodeDecl : String(nodeDecl);
      const first = range.match(/(\d+)/);
      const lower = first === null ? NaN : Number(first[1]);
      const curMajor = Number(process.versions.node.split(".")[0]);
      const passed = Number.isFinite(lower) && curMajor >= lower;
      return {
        passed,
        metric: `node ${curMajor} vs engines "${range}"`,
        expected: `node major >= ${Number.isFinite(lower) ? lower : "unparsed"}`,
        actual: `node ${curMajor}`,
        fix: passed ? undefined : "align the engines.node lower bound with the node runtime used for gating",
      };
    },
  },

  {
    id: "zero-runtime-deps",
    name: "zero runtime dependencies",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "The tool ships zero runtime deps; a workspace that declares dependencies gets an advisory warning.",
    run(ctx) {
      const r = readPackageJson(ctx);
      if (r.status === "missing") {
        return { passed: true, metric: "no package.json (no dependencies declared)" };
      }
      const pkg = r.pkg;
      if (pkg === undefined) {
        return {
          passed: false,
          metric: "package.json does not parse",
          details: r.error !== undefined ? [ellipsis(r.error, 200)] : undefined,
          fix: "fix the JSON syntax in package.json",
        };
      }
      const names = dependencyNames(pkg);
      return {
        passed: names.length === 0,
        metric: names.length === 0 ? "zero runtime dependencies" : `${names.length} runtime dependencies`,
        expected: "0 dependencies",
        actual: `${names.length} dependencies`,
        details: names.length > 0 ? [ellipsis(names.join(", "), 200)] : undefined,
        fix: names.length === 0
          ? undefined
          : "vendor what the port needs or move deps to devDependencies; runtime deps are advisory for foreign projects",
      };
    },
  },

  {
    id: "dep-allowlist",
    name: "dependencies within allowlist",
    category: "ops",
    severity: "warn",
    defaultOn: true,
    docs: "Any declared dependency must appear in the configured allowlist (empty by default: deny all extras).",
    run(ctx) {
      const r = readPackageJson(ctx);
      if (r.status === "missing") {
        return { passed: true, metric: "no package.json (no dependencies declared)" };
      }
      const pkg = r.pkg;
      if (pkg === undefined) {
        return {
          passed: false,
          metric: "package.json does not parse",
          details: r.error !== undefined ? [ellipsis(r.error, 200)] : undefined,
          fix: "fix the JSON syntax in package.json",
        };
      }
      const allow = ctx.accessor.get("gate.dep-allowlist.allow", [] as string[]);
      const names = dependencyNames(pkg);
      const extra = names.filter((n) => !allow.includes(n));
      return {
        passed: extra.length === 0,
        metric: extra.length === 0 ? `${names.length} dependencies, all allowed` : `${extra.length} dependencies outside allowlist`,
        expected: "0 unlisted dependencies",
        actual: extra.length === 0 ? "none" : extra.join(", "),
        details: extra.length > 0 ? [ellipsis(extra.join(", "), 200)] : undefined,
        fix: extra.length === 0 ? undefined : `remove these deps or extend gate.dep-allowlist.allow: ${ellipsis(extra.join(", "), 120)}`,
      };
    },
  },

  // -------------------------------------------------------------------------
  // integrity
  // -------------------------------------------------------------------------

  {
    id: "marker-integrity",
    name: "marker round-trip verified",
    category: "integrity",
    severity: "error",
    defaultOn: true,
    docs: "When a port is enabled, its marker round-trip hash must verify (not applicable otherwise).",
    run(ctx) {
      if (!ctx.enabled) return { passed: true, metric: "not enabled" };
      return {
        passed: ctx.markerOk,
        metric: ctx.markerOk ? "marker round-trip hash verified" : "marker round-trip hash mismatch",
        expected: "marker hash verified",
        actual: ctx.markerOk ? "verified" : "mismatch",
        fix: ctx.markerOk ? undefined : "re-run tsa enable so the marker hash chain is rewritten",
      };
    },
  },

  {
    id: "kill-switch-present",
    name: "kill-switch guard present",
    category: "integrity",
    severity: "error",
    defaultOn: true,
    docs: "When a port is enabled, the original module must contain the kill-switch check (not applicable otherwise).",
    run(ctx) {
      if (!ctx.enabled) return { passed: true, metric: "n/a" };
      const mod = ctx.meta.module;
      if (!mod) {
        return { passed: false, metric: "meta has no module path", fix: "re-run record/enable so meta.json carries the module path" };
      }
      const src = ctx.readText(mod);
      if (src === undefined) {
        return {
          passed: false,
          metric: `cannot read ${mod}`,
          fix: "restore the original module or re-record the port",
        };
      }
      const has = /TSA_DISABLE|TSA_UNIT_/.test(src);
      return {
        passed: has,
        metric: has ? "kill-switch check present" : "kill-switch check missing",
        expected: "TSA_DISABLE or TSA_UNIT_ guard in module",
        actual: has ? "present" : "missing",
        fix: has ? undefined : "re-run tsa enable so the kill-switch guard is injected into the module",
      };
    },
  },

  {
    id: "reproducible-build",
    name: "transpile output reproducible",
    category: "integrity",
    severity: "warn",
    defaultOn: true,
    docs: "Two consecutive transpiles of port.ts must emit byte-identical port.compiled.js.",
    run(ctx) {
      try {
        const tsPath = path.join(ctx.portDir, "port.ts");
        const srcHash = fnv1a32(fs.readFileSync(tsPath));
        const jsPath1 = compilePort(ctx.portDir);
        const hash1 = sha256File(jsPath1);
        const jsPath2 = compilePort(ctx.portDir);
        const hash2 = sha256File(jsPath2);
        const passed = hash1 === hash2;
        return {
          passed,
          metric: passed ? `stable transpile (src fnv1a32 ${srcHash}, js sha256 ${hash1.slice(0, 12)})` : "transpile output differs between runs",
          expected: "identical sha256 across two compiles",
          actual: passed ? hash1 : `${hash1.slice(0, 12)}... vs ${hash2.slice(0, 12)}...`,
          fix: passed ? undefined : "the transpiler emitted nondeterministic output: check for generated ids or timestamps in port.ts",
        };
      } catch (e) {
        return {
          passed: false,
          metric: "compile failed",
          details: [ellipsis(errText(e), 200)],
          fix: "fix the compile-transpile gate first",
        };
      }
    },
  },

  {
    id: "evidence-complete",
    name: "evidence records complete",
    category: "integrity",
    severity: "warn",
    defaultOn: true,
    docs: "The port dir needs enough evidence.jsonl records and no unresolved unknowns.jsonl entries.",
    run(ctx) {
      const min = ctx.accessor.get("gate.evidence-complete.min", 1);
      const evText = ctx.readText(path.join(ctx.portDir, "evidence.jsonl"));
      const evidenceCount = evText === undefined ? 0 : jsonlRows(evText).length;
      const unkText = ctx.readText(path.join(ctx.portDir, "unknowns.jsonl"));
      const unresolved =
        unkText === undefined
          ? 0
          : jsonlRows(unkText).filter((row) => {
              const ra = row.resolvedAt;
              return ra === undefined || ra === null || ra === "";
            }).length;
      const passed = evidenceCount >= min && unresolved === 0;
      const details: string[] = [];
      if (evText === undefined) details.push("no evidence.jsonl in port dir");
      if (evidenceCount < min) details.push(`evidence records ${evidenceCount} < min ${min}`);
      if (unresolved > 0) details.push(`${unresolved} unresolved unknowns in unknowns.jsonl`);
      return {
        passed,
        metric: `${evidenceCount} evidence records, ${unresolved} unresolved unknowns`,
        expected: `>= ${min} records, 0 unresolved`,
        actual: `${evidenceCount} records, ${unresolved} unresolved`,
        details: details.length > 0 ? details : undefined,
        fix: passed ? undefined : "attach rea-style evidence records and resolve the open unknowns before enabling",
      };
    },
  },
];
