/**
 * cli.ts — typed argument parser + command dispatch.
 *
 * Flags support --long, --long value, --long=value, --no-long (false),
 * bundled positionals, and per-command specs. `main.ts` routes through here.
 * Every command accepts --json for machine-readable output.
 */

import * as fs from "node:fs";
import * as path from "node:path";

export interface ParsedArgs {
  flags: Record<string, unknown>;
  positionals: string[];
}

export function parseArgs(argv: string[], boolFlags: Set<string>, listFlags: Set<string>, valueFlags: Set<string>): ParsedArgs {
  const flags: Record<string, unknown> = {};
  const positionals: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--") || (a.startsWith("-") && a.length > 1 && !/^-\d/.test(a))) {
      let name = a.replace(/^--?/, "");
      let value: string | undefined;
      const eq = name.indexOf("=");
      if (eq !== -1) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      let negated = false;
      if (name.startsWith("no-") && boolFlags.has(name.slice(3))) {
        negated = true;
        name = name.slice(3);
      }
      const needsValue = !boolFlags.has(name) && (valueFlags.has(name) || listFlags.has(name));
      if (value === undefined && needsValue && i + 1 < argv.length && !argv[i + 1].startsWith("--")) {
        value = argv[++i];
      }
      if (boolFlags.has(name)) {
        flags[name] = negated ? false : value === undefined ? true : value !== "false" && value !== "0";
      } else if (listFlags.has(name)) {
        const cur = (flags[name] as string[] | undefined) ?? [];
        cur.push(...(value ?? "").split(",").map((s) => s.trim()).filter(Boolean));
        flags[name] = cur;
      } else if (valueFlags.has(name)) {
        flags[name] = value ?? "true";
      } else {
        flags[name] = value !== undefined ? value : true; // unknown flag: tolerated (bool-ish)
      }
    } else {
      positionals.push(a);
    }
  }
  return { flags, positionals };
}

export function str(flags: Record<string, unknown>, key: string): string | undefined {
  const v = flags[key];
  return v === undefined || v === true ? undefined : String(v);
}

export function num(flags: Record<string, unknown>, key: string): number | undefined {
  const v = str(flags, key);
  if (v === undefined) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

export function bool(flags: Record<string, unknown>, key: string): boolean {
  return flags[key] === true || flags[key] === "true";
}

export function list(flags: Record<string, unknown>, key: string): string[] | undefined {
  const v = flags[key];
  if (v === undefined || v === true) return undefined;
  return (Array.isArray(v) ? v : String(v).split(",")).map((s: string) => s.trim()).filter(Boolean);
}

export function csvList(v: string | undefined): string[] | undefined {
  if (!v) return undefined;
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

export interface CommandDoc {
  name: string;
  group: string;
  summary: string;
  flags: string[];
}

/** The command surface (for help/completions/man; single source of truth). */
export const COMMANDS: CommandDoc[] = [
  { name: "init", group: "workspace", summary: "scaffold a .tsa workspace (config, dirs, example)", flags: ["--force", "--json"] },
  { name: "analyze", group: "pipeline", summary: "static scan for portable function units", flags: ["--json"] },
  { name: "scan", group: "pipeline", summary: "hotspot discovery (static + cpu-prof)", flags: ["--cpu-prof", "--top", "--json"] },
  { name: "bridge", group: "pipeline", summary: "scaffold .tsa/ports/<id> (port.ts + TASK.md)", flags: ["--id", "--module", "--functions", "--json"] },
  { name: "record", group: "pipeline", summary: "record the original's behavior (cases.jsonl)", flags: ["--count", "--module", "--fuzz", "--seed", "--adopt", "--lang", "--bench", "--sources", "--json"] },
  { name: "fuzz", group: "pipeline", summary: "generate adversarial cases (60 generators)", flags: ["--iterations", "--seed", "--categories", "--exclude", "--merge", "--module", "--json"] },
  { name: "build", group: "pipeline", summary: "compile + typecheck the port", flags: ["--typecheck", "--json"] },
  { name: "diff", group: "pipeline", summary: "replay every recorded case against the port", flags: ["--float-tolerance", "--ignore-key-order", "--actual", "--json"] },
  { name: "bench", group: "pipeline", summary: "statistical port vs original timing", flags: ["--budget", "--json"] },
  { name: "gate", group: "pipeline", summary: "40-rule definition of done", flags: ["--only", "--skip", "--json"] },
  { name: "verify", group: "pipeline", summary: "re-verify enabled units (auto-disable)", flags: ["--json"] },
  { name: "go", group: "pipeline", summary: "full pipeline in one shot", flags: ["--port", "--stop-on", "--skip", "--json"] },
  { name: "enable", group: "switches", summary: "swap the verified port in (marker block)", flags: ["--force", "--pct", "--json"] },
  { name: "disable", group: "switches", summary: "restore the original byte-for-byte", flags: ["--json"] },
  { name: "canary", group: "switches", summary: "adjust rollout percentage", flags: ["--pct", "--json"] },
  { name: "switches", group: "switches", summary: "kill-switch board", flags: ["--json"] },
  { name: "app", group: "app", summary: "whole-app mode (record|replay|front-door|wire|lift)", flags: ["--out", "--json"] },
  { name: "shadow", group: "app", summary: "generate a live capture harness (shadow.js)", flags: ["--out", "--json"] },
  { name: "status", group: "ops", summary: "all ports at a glance", flags: ["--json"] },
  { name: "cases", group: "ops", summary: "corpus inspection: list|stats|dedupe|merge", flags: ["--fn", "--limit", "--errors", "--apply", "--json"] },
  { name: "evidence", group: "ops", summary: "rea-style evidence: add|list|unknowns|verify", flags: ["--statement", "--confidence", "--authority", "--kind", "--loc", "--limit", "--question", "--why", "--json"] },
  { name: "audit", group: "ops", summary: "hash-chained action trail", flags: ["--limit", "--verify", "--json"] },
  { name: "watch", group: "ops", summary: "rerun a command when files change", flags: ["--command", "--debounce", "--json"] },
  { name: "doctor", group: "ops", summary: "25 environment checks", flags: ["--only", "--json"] },
  { name: "report", group: "ops", summary: "render verification reports (13 formats)", flags: ["--format", "--out", "--all-formats", "--json"] },
  { name: "package", group: "ops", summary: "tarball + sha256 manifest", flags: ["--output", "--include", "--json"] },
  { name: "selftest", group: "ops", summary: "run the built-in test suite", flags: ["--tap", "--quiet", "--t", "--json"] },
  { name: "features", group: "meta", summary: "the machine-counted feature index", flags: ["--category", "--md", "--json"] },
  { name: "generators", group: "meta", summary: "list fuzz generator traps", flags: ["--category", "--json"] },
  { name: "gates", group: "meta", summary: "list gate rule docs", flags: ["--category", "--json"] },
  { name: "config", group: "meta", summary: "inspect/merge config keys", flags: ["--set", "--get", "--keys", "--json"] },
  { name: "completions", group: "meta", summary: "emit bash/zsh/fish completions", flags: ["--shell"] },
  { name: "man", group: "meta", summary: "emit the roff manual page", flags: [] },
  { name: "mcp", group: "meta", summary: "run the MCP server over stdio (24 tools)", flags: [] },
  { name: "task", group: "meta", summary: "print the TASK.md agent handoff", flags: [] },
  { name: "clean", group: "meta", summary: "remove generated artifacts", flags: ["--all", "--json"] },
  { name: "version", group: "meta", summary: "print the version", flags: [] },
  { name: "help", group: "meta", summary: "this help", flags: [] },
];

export function helpText(version: string): string {
  const groups = new Map<string, CommandDoc[]>();
  for (const c of COMMANDS) {
    if (!groups.has(c.group)) groups.set(c.group, []);
    groups.get(c.group)!.push(c);
  }
  const lines: string[] = [];
  lines.push(`typescript-anything ${version} — rewrite any app's logic in TypeScript, one verified unit at a time.`);
  lines.push("");
  lines.push("Loop per unit: analyze -> bridge -> record -> write port.ts -> build -> diff -> bench -> gate -> enable -> verify");
  lines.push("");
  for (const [group, cmds] of groups) {
    lines.push(`${group}:`);
    for (const c of cmds) {
      lines.push(`  ${c.name.padEnd(12)} ${c.summary}`);
    }
    lines.push("");
  }
  lines.push("Kill switches: TSA_DISABLE=1 (global), TSA_UNIT_<ID>=1 (per unit). tsany port is verified before it runs.");
  lines.push("Every command accepts --json. Config: .tsa/config.json + TSA_* env overrides.");
  return lines.join("\n");
}
