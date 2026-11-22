#!/usr/bin/env node
import path from 'node:path';
import type { ParsedArgs, App, CommandSpec, Logger } from './types.js';
import { loadConfig } from './config.js';
import { buildApp } from './registry.js';
import { createLogger } from './logger.js';
import { CORE_COMMANDS, CORE_COMMAND_MAP } from './commands/index.js';

const USAGE = `typescript-anything — proof-based JavaScript to TypeScript rewriter

Pipeline: record → port → replay → diff → gate → swap in (revert = kill switch)

Usage: ta <command> [flags]

Core commands:
  init        Create ta.config.json with sensible defaults
  analyze     Inventory the project (files, JS vs TS, exports, findings)
  record      Record runtime evidence (cases.jsonl) from the ORIGINAL code
  port        Port JS sources toward TS (evidence types + reversible markers)
  replay      Re-run recorded cases against the PORTED code
  diff        Compare original vs ported outputs — THE proof step
  gate        Quality gate: parity + markers + size + typecheck + tests
  bench       Benchmark original vs ported (p50/p95/p99 + memory)
  fuzz        Adversarial input barrage from all corpora
  shadow      Run both implementations live on the same inputs
  report      Aggregate artifacts into REPORT.md / REPORT.html
  watch       Watch sources and re-verify on change
  revert      Kill switch: byte-exact undo of the port
  doctor      Self-audit: environment, registry, codecs, diff sanity
  ci          CI mode with GitHub annotations
  modules     Inspect the module registry (list/count/info)
  features    Inspect the feature catalog (list/count/search)
  version     Print version

Global flags: --json  --quiet  --verbose  --config <file>  --root <dir>

Learn more: https://github.com/axoneX-code/typescript-anything`;

export function parseArgs(argv: string[]): ParsedArgs {
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') { positionals.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith('--')) { positionals.push(a); continue; }
    const body = a.slice(2);
    const eq = body.indexOf('=');
    if (eq >= 0) { flags[body.slice(0, eq)] = body.slice(eq + 1); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--') && !next.startsWith('-')) {
      flags[body] = next;
      i++;
    } else {
      flags[body] = true;
    }
  }
  return { positionals, flags, raw: [...argv] };
}

const GLOBAL_FLAGS = new Set(['json', 'quiet', 'verbose', 'config', 'root', 'artifacts']);

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const parsed = parseArgs(argv);
  const level: 'debug' | 'info' | 'warn' | 'error' | 'silent' = parsed.flags.quiet === true
    ? 'silent'
    : parsed.flags.verbose === true ? 'debug' : 'info';
  const log = createLogger(level, parsed.flags.json === true);

  const commandName = parsed.positionals.shift() ?? 'help';
  const rest = { ...parsed, positionals: parsed.positionals };

  if (commandName === 'help' || commandName === '--help') {
    process.stdout.write(USAGE + '\n');
    return 0;
  }

  const rootFlag = typeof parsed.flags.root === 'string' ? String(parsed.flags.root) : process.cwd();
  const projectRoot = path.resolve(rootFlag);
  const configOverride: Record<string, unknown> = {};
  if (typeof parsed.flags.artifacts === 'string') configOverride.artifactsDir = String(parsed.flags.artifacts);

  let config;
  try {
    config = await loadConfig(projectRoot, configOverride as never);
  } catch (err) {
    log.error(`cannot load config: ${String(err)}`);
    return 1;
  }

  let app: App;
  try {
    app = buildApp(config, log as Logger);
  } catch (err) {
    log.error(`module registry failed to build: ${String(err)}`);
    return 1;
  }

  const command: CommandSpec | undefined =
    CORE_COMMAND_MAP.get(commandName) ??
    app.plugins.commands.find((c) => c.name === commandName);
  if (!command) {
    log.error(`unknown command '${commandName}' — run \`ta help\``);
    return 2;
  }

  const ctx = { config, log, app };
  try {
    return await command.run(rest, ctx);
  } catch (err) {
    log.error(`command '${commandName}' failed: ${String(err instanceof Error ? err.stack ?? err.message : err)}`);
    return 1;
  } finally {
    await app.bus.emit('app:exit', { command: commandName });
  }
}

process.exitCode = await main();

// ---------------------------------------------------------------------------
// Legacy v2 CLI surface (typed flag parser + command docs). The v2 engine
// (main.ts and the flat command files) still dispatches through it; the
// 4-flag-set parser is exposed as `parseArgsLegacy` because `parseArgs`
// above is the v3 API. Bodies preserved verbatim from v2.
// ---------------------------------------------------------------------------

export interface LegacyParsedArgs {
  flags: Record<string, unknown>;
  positionals: string[];
}

export function parseArgsLegacy(argv: string[], boolFlags: Set<string>, listFlags: Set<string>, valueFlags: Set<string>): LegacyParsedArgs {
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

export interface CommandDoc {
  name: string;
  group: string;
  summary: string;
  flags: string[];
}

/** The legacy command surface (for help/completions/man; single source of truth). */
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
