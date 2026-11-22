/**
 * doctorchecks.ts - the DOCTOR_CHECKS registry behind `tsa doctor`.
 *
 * 25 environment checks in five categories:
 *   runtime    (4)  node version, type stripping, writable cwd, disk space
 *   toolchain  (3)  tsc, git, tar
 *   workspace  (6)  ports root, port meta, cases, orphans, config, state
 *   integrity  (6)  compile, markers, kill switch, audit chain, evidence, features
 *   docs       (6)  license, readme, changelog, package.json, lockfile, dist
 *
 * Every check returns a DoctorResult and NEVER throws (fail/warn instead),
 * never prints (results carry the message) and never exits the process.
 * Messages are short, factual, ASCII.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { DoctorCheck, DoctorCtx, DoctorResult } from "./contracts.js";
import { ROOT_DIR, compilePort, ellipsis, fmtBytes, sha256Hex } from "./util.js";
import { hasMarked } from "./markers.js";

// ---------------------------------------------------------------------------
// Helpers (module-local; nothing here throws)
// ---------------------------------------------------------------------------

function res(status: DoctorResult["status"], message: string, fix?: string): DoctorResult {
  return fix === undefined ? { status, message } : { status, message, fix };
}

/** Read a text file as utf8; undefined when missing or unreadable. */
function readText(file: string): string | undefined {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

/** JSON.parse without throwing; undefined on bad or missing input. */
function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** First non-empty line of a command's output (stdout, else stderr). */
function firstLine(out: { stdout: string; stderr: string }): string {
  return (out.stdout || out.stderr).split("\n")[0].trim();
}

interface JsonlRow {
  /** 1-based physical line number in the file */
  line: number;
  row: Record<string, unknown>;
}

/** Parse JSONL keeping line numbers; badLine is the first non-parsable line. */
function parseJsonl(text: string): { rows: JsonlRow[]; badLine: number } {
  const rows: JsonlRow[] = [];
  let badLine = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t || t.startsWith("//") || t.startsWith("#")) continue;
    const v = parseJson(t);
    if (isRecord(v)) rows.push({ line: i + 1, row: v });
    else if (badLine === 0) badLine = i + 1;
  }
  return { rows, badLine };
}

/** meta.json essentials per port dir (parse failure means no module, not enabled). */
interface PortMetaLite {
  id: string;
  module: string | undefined;
  enabled: boolean;
}

function portMetas(ctx: DoctorCtx): PortMetaLite[] {
  const out: PortMetaLite[] = [];
  for (const id of ctx.portIds) {
    const v = parseJson(readText(path.join(ctx.portsRoot, id, "meta.json")));
    out.push({
      id,
      module: isRecord(v) && typeof v.module === "string" ? v.module : undefined,
      enabled: isRecord(v) && v.enabled === true,
    });
  }
  return out;
}

/** Port ids recorded as enabled in .tsa/state.json (when it exists). */
function stateEnabledIds(ctx: DoctorCtx): string[] {
  const v = parseJson(readText(path.join(ctx.cwd, ROOT_DIR, "state.json")));
  if (!isRecord(v)) return [];
  const enabled = v.enabled;
  if (!isRecord(enabled)) return [];
  return Object.keys(enabled).filter((k) => enabled[k] === true);
}

/** Free bytes at dir; undefined when statfs is unavailable or fails. */
function freeBytes(dir: string): number | undefined {
  try {
    if (typeof fs.statfsSync !== "function") return undefined;
    const st = fs.statfsSync(dir);
    return st.bavail * st.bsize;
  } catch {
    return undefined;
  }
}

const MB = 1024 * 1024;

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

export const DOCTOR_CHECKS: DoctorCheck[] = [
  // ---- runtime --------------------------------------------------------------
  {
    id: "node-version",
    name: "Node version",
    category: "runtime",
    docs: "Node >= 18 is required; 16/17 warn, older fails.",
    run(ctx: DoctorCtx): DoctorResult {
      const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(ctx.nodeVersion.trim());
      if (!m) return res("fail", `cannot parse node version "${ctx.nodeVersion}"`, "install Node 18 or newer");
      const major = Number(m[1]);
      if (major >= 18) return res("pass", `node ${ctx.nodeVersion} (>= 18)`);
      if (major === 16 || major === 17)
        return res("warn", `node ${ctx.nodeVersion} (>= 18 recommended)`, "upgrade to Node 18 or newer");
      return res("fail", `node ${ctx.nodeVersion} is too old (>= 18 required)`, "upgrade to Node 18 or newer");
    },
  },
  {
    id: "node-strip-types",
    name: "Node type stripping",
    category: "runtime",
    docs: "Native type stripping (process.features.typescript) lets .ts run directly.",
    run(): DoctorResult {
      const feat = (process as unknown as { features?: { typescript?: unknown } }).features?.typescript;
      if (typeof feat === "string") return res("pass", `native TS strip available (v${feat})`);
      if (typeof feat === "boolean") return res("pass", "native TS strip available");
      return res("warn", "no native TS type stripping in this node", "run ports via tsc compile");
    },
  },
  {
    id: "cwd-writable",
    name: "Writable cwd",
    category: "runtime",
    docs: "The working directory must be writable (ports, cases and state live there).",
    run(ctx: DoctorCtx): DoctorResult {
      try {
        fs.accessSync(ctx.cwd, fs.constants.W_OK);
        return res("pass", "cwd is writable");
      } catch {
        return res("fail", "cwd is not writable", "fix directory permissions");
      }
    },
  },
  {
    id: "disk-space",
    name: "Disk space",
    category: "runtime",
    docs: "At least 100 MB free is needed; 20-100 MB warns, below 20 MB fails.",
    run(ctx: DoctorCtx): DoctorResult {
      const free = freeBytes(ctx.cwd);
      if (free === undefined) return res("warn", "statfs unavailable (cannot check disk space)");
      if (free >= 100 * MB) return res("pass", `${fmtBytes(free)} free on cwd`);
      if (free >= 20 * MB)
        return res("warn", `only ${fmtBytes(free)} free on cwd (>= 100 MB recommended)`, "free up disk space");
      return res("fail", `${fmtBytes(free)} free on cwd (< 20 MB)`, "free up disk space");
    },
  },

  // ---- toolchain -----------------------------------------------------------
  {
    id: "tsc-available",
    name: "TypeScript compiler",
    category: "toolchain",
    docs: "A local typescript package or tsc on PATH is needed to transpile ports.",
    run(ctx: DoctorCtx): DoctorResult {
      const local = path.join(ctx.cwd, "node_modules", "typescript", "lib", "tsc.js");
      if (fs.existsSync(local)) return res("pass", "local typescript found");
      const out = ctx.exec("tsc", ["--version"]);
      if (out.ok) return res("pass", `tsc on PATH (${firstLine(out)})`);
      return res("warn", "typescript not found (local or on PATH)", "npm install --save-dev typescript");
    },
  },
  {
    id: "git-available",
    name: "git on PATH",
    category: "toolchain",
    docs: "git is optional; marker-block edits still work without it.",
    run(ctx: DoctorCtx): DoctorResult {
      const out = ctx.exec("git", ["--version"]);
      if (out.ok) {
        const v = firstLine(out);
        return res("pass", v.length > 0 ? v : "git available");
      }
      return res("warn", "git not on PATH (markers still work)");
    },
  },
  {
    id: "tar-available",
    name: "tar on PATH",
    category: "toolchain",
    docs: "tar is optional; it powers the package step.",
    run(ctx: DoctorCtx): DoctorResult {
      const out = ctx.exec("tar", ["--version"]);
      if (out.ok) {
        const v = firstLine(out);
        return res("pass", v.length > 0 ? v : "tar available");
      }
      return res("warn", "tar not on PATH (package step disabled)");
    },
  },

  // ---- workspace -----------------------------------------------------------
  {
    id: "ports-root",
    name: "Ports root",
    category: "workspace",
    docs: ".tsa/ports holds one directory per port (meta, cases, port.ts).",
    run(ctx: DoctorCtx): DoctorResult {
      if (!ctx.hasPortsRoot) {
        if (fs.existsSync(path.join(ctx.cwd, ROOT_DIR)))
          return res("warn", ".tsa present but no ports directory", "run tsa record to create the first port");
        return res("warn", ".tsa not initialized (run tsa init)", "run tsa init");
      }
      if (ctx.portIds.length === 0) return res("warn", ".tsa/ports present but no ports", "run tsa record");
      return res("pass", `.tsa/ports present with ${ctx.portIds.length} ports`);
    },
  },
  {
    id: "port-meta-valid",
    name: "Port metadata",
    category: "workspace",
    docs: "Every port directory carries a meta.json with id and a functions array.",
    run(ctx: DoctorCtx): DoctorResult {
      if (ctx.portIds.length === 0) return res("pass", "no ports yet");
      const bad: string[] = [];
      for (const id of ctx.portIds) {
        const v = parseJson(readText(path.join(ctx.portsRoot, id, "meta.json")));
        const ok = isRecord(v) && typeof v.id === "string" && v.id.length > 0 && Array.isArray(v.functions);
        if (!ok) bad.push(id);
      }
      if (bad.length > 0)
        return res("fail", `invalid meta.json: ${bad.join(", ")}`, "re-bridge or delete these port dirs");
      return res("pass", `${ctx.portIds.length} port metas valid`);
    },
  },
  {
    id: "cases-present",
    name: "Recorded cases",
    category: "workspace",
    docs: "Every port has a non-empty cases.jsonl recorded from real calls.",
    run(ctx: DoctorCtx): DoctorResult {
      if (ctx.portIds.length === 0) return res("pass", "no ports yet");
      const missing: string[] = [];
      for (const id of ctx.portIds) {
        const text = readText(path.join(ctx.portsRoot, id, "cases.jsonl"));
        const nonBlank = (text ?? "").split("\n").filter((l) => l.trim().length > 0).length;
        if (nonBlank < 1) missing.push(id);
      }
      if (missing.length > 0)
        return res("warn", `no recording yet (run tsa record): ${missing.join(", ")}`, "run tsa record");
      return res("pass", `${ctx.portIds.length} ports have recorded cases`);
    },
  },
  {
    id: "orphan-cases",
    name: "Orphan port dirs",
    category: "workspace",
    docs: "Port directories without meta.json are leftovers to delete or re-bridge.",
    run(ctx: DoctorCtx): DoctorResult {
      const orphans: string[] = [];
      if (!fs.existsSync(ctx.portsRoot)) return res("pass", "no orphan port dirs");
      try {
        for (const e of fs.readdirSync(ctx.portsRoot, { withFileTypes: true })) {
          if (e.isDirectory() && !fs.existsSync(path.join(ctx.portsRoot, e.name, "meta.json"))) orphans.push(e.name);
        }
      } catch {
        return res("warn", "cannot list .tsa/ports", "run tsa init");
      }
      if (orphans.length > 0)
        return res("warn", `orphan port dirs (no meta.json): ${orphans.join(", ")}`, "delete or re-bridge these dirs");
      return res("pass", "no orphan port dirs");
    },
  },
  {
    id: "config-valid",
    name: "config.json",
    category: "workspace",
    docs: ".tsa/config.json, when present, must parse as a JSON object.",
    run(ctx: DoctorCtx): DoctorResult {
      if (!ctx.configExists) return res("pass", "no config.json (defaults in use)");
      const v = parseJson(readText(path.join(ctx.cwd, ROOT_DIR, "config.json")));
      if (isRecord(v)) return res("pass", "config.json valid");
      return res("fail", "config.json is invalid JSON", "fix or delete .tsa/config.json");
    },
  },
  {
    id: "state-valid",
    name: "state.json",
    category: "workspace",
    docs: ".tsa/state.json, when present, must parse as a JSON object.",
    run(ctx: DoctorCtx): DoctorResult {
      if (!ctx.stateExists) return res("skip", "no state.json yet");
      const v = parseJson(readText(path.join(ctx.cwd, ROOT_DIR, "state.json")));
      if (isRecord(v)) return res("pass", "state.json valid");
      return res("fail", "state.json is invalid JSON", "delete .tsa/state.json (it is regenerated)");
    },
  },

  // ---- integrity -----------------------------------------------------------
  {
    id: "port-compile",
    name: "Port compiles",
    category: "integrity",
    docs: "The first port's port.ts must transpile with the TypeScript compiler.",
    run(ctx: DoctorCtx): DoctorResult {
      const id = ctx.portIds[0];
      if (id === undefined) return res("skip", "no ports to compile");
      try {
        compilePort(path.join(ctx.portsRoot, id));
        return res("pass", `port transpiles (${id})`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        return res("fail", `${id}: ${ellipsis(msg, 120)}`, "fix port.ts, then re-run tsa doctor");
      }
    },
  },
  {
    id: "marker-integrity",
    name: "Marker integrity",
    category: "integrity",
    docs: "Every enabled port keeps its marker block in the original module.",
    run(ctx: DoctorCtx): DoctorResult {
      const enabled = portMetas(ctx).filter((m) => m.enabled);
      if (enabled.length === 0) return res("skip", "no enabled ports");
      const bad: string[] = [];
      for (const p of enabled) {
        if (p.module === undefined || !hasMarked(path.resolve(ctx.cwd, p.module), p.id)) bad.push(p.id);
      }
      if (bad.length > 0)
        return res("fail", `markers missing: ${bad.join(", ")}`, "run tsa enable <id> (marker lost)");
      return res("pass", `${enabled.length} enabled ports carry markers`);
    },
  },
  {
    id: "kill-switch-env",
    name: "Kill switch",
    category: "integrity",
    docs: "TSA_DISABLE=1 falls back to originals; enabled shims must guard on it.",
    run(ctx: DoctorCtx): DoctorResult {
      // enabled = meta.json enabled ports, plus ids marked enabled in .tsa/state.json
      // that still exist on disk (module path always comes from meta.json).
      const metas = portMetas(ctx);
      const byId = new Map<string, PortMetaLite>(metas.map((m) => [m.id, m]));
      const enabled = metas.filter((m) => m.enabled);
      for (const id of stateEnabledIds(ctx)) {
        const m = byId.get(id);
        if (m !== undefined && !enabled.includes(m)) enabled.push(m);
      }
      if (enabled.length === 0) return res("skip", "no enabled ports");
      const v = process.env.TSA_DISABLE;
      if (v !== undefined && v !== "1" && v !== "0" && v !== "")
        return res("fail", `TSA_DISABLE=${JSON.stringify(v)} (expected unset, "1" or "0")`, "set TSA_DISABLE=1 or unset it");
      let honored = 0;
      for (const p of enabled) {
        const text = p.module === undefined ? undefined : readText(path.resolve(ctx.cwd, p.module));
        if (text !== undefined && text.includes("TSA_DISABLE")) honored++;
      }
      if (honored === 0)
        return res("fail", "enabled shim missing TSA_DISABLE check", "re-run tsa enable to restore the guarded shim");
      const engaged = v === "1" ? "; kill switch engaged" : "";
      return res("pass", `TSA_DISABLE honored by enabled shims (${honored}/${enabled.length}${engaged})`);
    },
  },
  {
    id: "audit-chain",
    name: "Audit chain",
    category: "integrity",
    docs: ".tsa/audit.jsonl rows are hash-chained; a break means tampering.",
    run(ctx: DoctorCtx): DoctorResult {
      const text = readText(path.join(ctx.cwd, ROOT_DIR, "audit.jsonl"));
      if (text === undefined) return res("skip", "no audit trail yet");
      const { rows, badLine } = parseJsonl(text);
      if (badLine > 0) return res("fail", `audit chain broken at line ${badLine} (invalid JSON)`);
      let verified = 0;
      let prevHash = "";
      for (const { line, row } of rows) {
        for (const k of ["ts", "action", "prevHash", "hash"] as const) {
          if (typeof row[k] !== "string" || (row[k] as string).length === 0)
            return res("fail", `audit chain broken at line ${line} (missing ${k})`);
        }
        const hash = row.hash as string;
        const ph = row.prevHash as string;
        if (!/^[0-9a-f]{64}$/.test(hash) || !/^[0-9a-f]{64}$/.test(ph))
          return res("fail", `audit chain broken at line ${line} (hash not 64 hex chars)`);
        if (prevHash !== "" && ph !== prevHash)
          return res("fail", `audit chain broken at line ${line} (prevHash mismatch)`);
        const rest: Record<string, unknown> = { ...row };
        delete rest.hash;
        if (sha256Hex(ph + JSON.stringify(rest)) === hash) verified++;
        prevHash = hash;
      }
      if (rows.length === 0) return res("skip", "no audit events yet");
      return res("pass", `audit chain intact (${rows.length} events${verified === rows.length ? ", hashes verified" : ""})`);
    },
  },
  {
    id: "evidence-schema",
    name: "Evidence ledger",
    category: "integrity",
    docs: "Evidence rows need id, confidence, statement and authority.",
    run(ctx: DoctorCtx): DoctorResult {
      // evidence lives per port: .tsa/ports/<id>/evidence.jsonl (+ unknowns.jsonl)
      const files: string[] = [];
      const portsDir = ctx.portsRoot;
      try {
        for (const id of fs.readdirSync(portsDir)) {
          const ev = path.join(portsDir, id, "evidence.jsonl");
          const un = path.join(portsDir, id, "unknowns.jsonl");
          if (fs.existsSync(ev)) files.push(ev);
          if (fs.existsSync(un)) files.push(un);
        }
      } catch {
        /* no ports dir */
      }
      if (files.length === 0) return res("skip", "no evidence recorded yet");
      const bad: string[] = [];
      let total = 0;
      for (const file of files) {
        const text = readText(file);
        if (text === undefined) continue;
        const { rows } = parseJsonl(text);
        total += rows.length;
        for (const { line, row } of rows) {
          const id = typeof row.id === "string" && row.id.length > 0 ? row.id : `line ${line}`;
          const isUnknowns = path.basename(file) === "unknowns.jsonl";
          const confidenceOk = isUnknowns || row.confidence === "observed" || row.confidence === "derived" || row.confidence === "inferred";
          const statementOk = typeof (row.statement ?? row.question) === "string" && String(row.statement ?? row.question ?? "").length > 0;
          const authorityOk = isUnknowns || (typeof row.authority === "string" && row.authority.length > 0);
          if (!confidenceOk || !statementOk || !authorityOk) bad.push(id);
        }
      }
      if (bad.length > 0)
        return res("fail", `evidence rows violate the schema: ${bad.join(", ")}`, "fix or drop these evidence rows");
      return res("pass", `${total} evidence/unknowns rows valid (${files.length} files)`);
    },
  },
  {
    id: "features-manifest",
    name: "Features manifest",
    category: "integrity",
    docs: "FEATURES.md must claim the machine-counted feature total (>= 500).",
    run(ctx: DoctorCtx): DoctorResult {
      const text = readText(path.join(ctx.cwd, "FEATURES.md"));
      if (text === undefined) return res("warn", "FEATURES.md missing (run tsa features --md)", "run tsa features --md");
      const m = /(\d+)\+? features/i.exec(text);
      if (!m) return res("warn", "FEATURES.md claims no feature count", "run tsa features --md");
      const n = Number(m[1]);
      if (n < 500) return res("warn", `FEATURES.md claims only ${n} features`);
      return res("pass", `FEATURES.md claims ${n}${m[0].includes("+") ? "+" : ""} features`);
    },
  },

  // ---- docs ----------------------------------------------------------------
  {
    id: "license-present",
    name: "License",
    category: "docs",
    docs: "A LICENSE file at the repo root.",
    run(ctx: DoctorCtx): DoctorResult {
      const hit = ["LICENSE", "LICENSE.md", "LICENSE.txt"].find((n) => fs.existsSync(path.join(ctx.cwd, n)));
      if (hit !== undefined) return res("pass", `license present (${hit})`);
      return res("warn", "no LICENSE file", "add a LICENSE file (e.g. MIT)");
    },
  },
  {
    id: "readme-present",
    name: "README",
    category: "docs",
    docs: "A README.md with real content (> 500 bytes).",
    run(ctx: DoctorCtx): DoctorResult {
      let size = -1;
      try {
        size = fs.statSync(path.join(ctx.cwd, "README.md")).size;
      } catch {
        size = -1;
      }
      if (size > 500) return res("pass", `README.md present (${fmtBytes(size)})`);
      return res("warn", "README.md too thin/missing", "document install and usage in README.md");
    },
  },
  {
    id: "changelog-present",
    name: "Changelog",
    category: "docs",
    docs: "A CHANGELOG.md records verified releases.",
    run(ctx: DoctorCtx): DoctorResult {
      if (fs.existsSync(path.join(ctx.cwd, "CHANGELOG.md"))) return res("pass", "CHANGELOG.md present");
      return res("warn", "no CHANGELOG.md", "keep a CHANGELOG.md of verified releases");
    },
  },
  {
    id: "package-json-valid",
    name: "package.json",
    category: "docs",
    docs: "package.json parses and carries name and version strings.",
    run(ctx: DoctorCtx): DoctorResult {
      const file = path.join(ctx.cwd, "package.json");
      const text = readText(file);
      if (text === undefined) return res("fail", "package.json missing", "npm init");
      const v = parseJson(text);
      if (isRecord(v) && typeof v.name === "string" && v.name.length > 0 && typeof v.version === "string" && v.version.length > 0)
        return res("pass", `package.json valid (${v.name}@${v.version})`);
      return res("fail", "package.json invalid", "fix the name and version fields");
    },
  },
  {
    id: "npm-lockfile",
    name: "Lockfile",
    category: "docs",
    docs: "A lockfile pins the dependency tree.",
    run(ctx: DoctorCtx): DoctorResult {
      const hit = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock"].find((n) => fs.existsSync(path.join(ctx.cwd, n)));
      if (hit !== undefined) return res("pass", `lockfile present (${hit})`);
      if (!fs.existsSync(path.join(ctx.cwd, "package.json")))
        return res("skip", "no lockfile (not a package dir?)");
      return res("warn", "no lockfile", "npm install to generate package-lock.json");
    },
  },
  {
    id: "dist-built",
    name: "Dist build",
    category: "docs",
    docs: "dist/main.js is the built CLI entry.",
    run(ctx: DoctorCtx): DoctorResult {
      if (fs.existsSync(path.join(ctx.cwd, "dist", "main.js"))) return res("pass", "dist built (node dist/main.js)");
      return res("warn", "dist not built (npm run build)");
    },
  },
];
