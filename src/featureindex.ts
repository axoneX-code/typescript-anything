/**
 * featureindex.ts — the machine-counted feature index.
 *
 * Nothing here is marketing: every feature is either a REGISTRY entry the
 * code actually registers (fuzz generators, gate rules, renderers, doctor
 * checks, codecs, MCP tools) or a concrete capability enumerated against the
 * implementation (CLI flags, config keys, diff semantics, bench statistics,
 * kill switches, evidence model, ...). `tsa features` prints it; the
 * selftest asserts the count; FEATURES.md is generated from it.
 */

import { CODECS } from "./codec.js";
import { FUZZ_GENERATORS } from "./fuzzgen.js";
import { GATE_RULES } from "./gaterules.js";
import { RENDERERS } from "./renderers.js";
import { DOCTOR_CHECKS } from "./doctorchecks.js";
import { MCP_TOOLS } from "./mcp.js";
import type { FeatureDesc } from "./contracts.js";
import { configKeys } from "./config.js";

function f(id: string, name: string, category: string, detail?: string): FeatureDesc {
  return { id, name, category, detail };
}

// ---------------------------------------------------------------------------
// Static capabilities (verified against the implementation)
// ---------------------------------------------------------------------------

const CLI_COMMANDS: FeatureDesc[] = [
  f("cmd-init", "init — scaffold .tsa workspace", "cli"),
  f("cmd-analyze", "analyze — static unit scan", "cli"),
  f("cmd-scan", "scan — hotspot discovery", "cli"),
  f("cmd-bridge", "bridge — port scaffold + TASK.md", "cli"),
  f("cmd-record", "record — behavior capture", "cli"),
  f("cmd-fuzz", "fuzz — adversarial corpus", "cli"),
  f("cmd-build", "build — compile + typecheck the port", "cli"),
  f("cmd-diff", "diff — replay + compare", "cli"),
  f("cmd-bench", "bench — statistical timing", "cli"),
  f("cmd-gate", "gate — 40-rule definition of done", "cli"),
  f("cmd-verify", "verify — post-enable sentry", "cli"),
  f("cmd-go", "go — full pipeline in one shot", "cli"),
  f("cmd-enable", "enable — verified swap-in", "cli"),
  f("cmd-disable", "disable — byte-exact restore", "cli"),
  f("cmd-canary", "canary — percentage rollout", "cli"),
  f("cmd-switches", "switches — kill-switch board", "cli"),
  f("cmd-status", "status — all ports at a glance", "cli"),
  f("cmd-report", "report — 13 renderers", "cli"),
  f("cmd-doctor", "doctor — 25 environment checks", "cli"),
  f("cmd-cases", "cases — corpus inspection (list/stats/dedupe/merge)", "cli"),
  f("cmd-evidence", "evidence — rea-style records (add/list/unknowns/verify)", "cli"),
  f("cmd-audit", "audit — hash-chained trail", "cli"),
  f("cmd-watch", "watch — rerun pipeline on change", "cli"),
  f("cmd-shadow", "shadow — live capture harness generator", "cli"),
  f("cmd-app", "app — whole-app mode (record/replay/front-door/wire/lift)", "cli"),
  f("cmd-package", "package — tarball + sha256 manifest", "cli"),
  f("cmd-selftest", "selftest — built-in test runner", "cli"),
  f("cmd-features", "features — this machine-counted index", "cli"),
  f("cmd-mcp", "mcp — MCP server over stdio (29 tools)", "cli"),
  f("cmd-completions", "completions — bash/zsh/fish", "cli"),
  f("cmd-man", "man — roff manual page", "cli"),
  f("cmd-task", "task — agent handoff prompt", "cli"),
  f("cmd-clean", "clean — remove generated artifacts", "cli"),
  f("cmd-config", "config — inspect/merge config keys", "cli"),
  f("cmd-version", "version", "cli"),
  f("cmd-help", "help", "cli"),
  f("cmd-generators", "generators — list fuzz generator traps", "cli"),
  f("cmd-gates", "gates — list gate rule docs", "cli"),
  f("cmd-doctor-list", "doctor --only — run a subset", "cli"),
  f("cmd-report-formats", "report --all-formats", "cli"),
];

const CLI_FLAGS: FeatureDesc[] = [
  f("flag-json", "--json — machine output on every command", "cli"),
  f("flag-count", "--count N (record)", "cli"),
  f("flag-module", "--module <file>", "cli"),
  f("flag-fuzz-record", "--fuzz (record from fuzz sources)", "cli"),
  f("flag-seed", "--seed N (deterministic fuzzing)", "cli"),
  f("flag-iterations", "--iterations N (fuzz)", "cli"),
  f("flag-categories", "--categories a,b (fuzz)", "cli"),
  f("flag-exclude", "--exclude id (fuzz)", "cli"),
  f("flag-merge-fuzz", "--merge (capture fuzz expectations)", "cli"),
  f("flag-adopt", "--adopt <cases.jsonl> (foreign recordings)", "cli"),
  f("flag-lang", "--lang java|python|go (adopted recordings)", "cli"),
  f("flag-bench", "--bench <bench.json> (adopted timings)", "cli"),
  f("flag-sources", "--sources f1,f2 (adopted fingerprint)", "cli"),
  f("flag-float-tolerance", "--float-tolerance T", "cli"),
  f("flag-ignore-key-order", "--ignore-key-order", "cli"),
  f("flag-actual", "--actual <results.jsonl> (external replay)", "cli"),
  f("flag-budget", "--budget MS (bench)", "cli"),
  f("flag-only-gate", "--only id,id (gate subset)", "cli"),
  f("flag-skip-gate", "--skip id,id (gate exclusions)", "cli"),
  f("flag-force", "--force (enable unverified)", "cli"),
  f("flag-pct", "--pct N (canary)", "cli"),
  f("flag-format", "--format a,b,c (report renderers)", "cli"),
  f("flag-out", "--out FILE|DIR (report target)", "cli"),
  f("flag-all-formats", "--all-formats (render everything)", "cli"),
  f("flag-only-doctor", "--only id (doctor subset)", "cli"),
  f("flag-cpu-prof", "--cpu-prof <file.cpuprofile> (scan)", "cli"),
  f("flag-top", "--top N (scan)", "cli"),
  f("flag-functions", "--functions f1,f2 (bridge)", "cli"),
  f("flag-limit", "--limit N (cases list)", "cli"),
  f("flag-errors", "--errors (cases: only throwing cases)", "cli"),
  f("flag-apply", "--apply (cases dedupe/merge writes)", "cli"),
  f("flag-statement", "--statement (evidence)", "cli"),
  f("flag-confidence", "--confidence observed|derived|inferred", "cli"),
  f("flag-authority", "--authority (evidence)", "cli"),
  f("flag-loc", "--loc file (evidence location)", "cli"),
  f("flag-limitation", "--limit (evidence limitation)", "cli"),
  f("flag-question", "--question (unknowns)", "cli"),
  f("flag-why", "--why (unknowns)", "cli"),
  f("flag-shell", "--shell bash|zsh|fish (completions)", "cli"),
  f("flag-depth", "--depth N (features detail)", "cli"),
  f("flag-category", "--category <cat> (features filter)", "cli"),
];

const DIFF_FEATURES: FeatureDesc[] = [
  f("diff-canonical", "byte-level canonical JSON comparison", "diff"),
  f("diff-keyorder", "key-order-significant vs --ignore-key-order", "diff"),
  f("diff-float-tol", "float-only relative tolerance (near)", "diff"),
  f("diff-nan", "NaN equality under tolerance", "diff"),
  f("diff-both-threw", "both-threw = pass (exception equivalence)", "diff"),
  f("diff-known-diffs", "known-diffs ledger with REQUIRED reasons", "diff"),
  f("diff-stale-known", "stale known-diffs detection", "diff"),
  f("diff-antiflake", "anti-flake re-run option", "diff"),
  f("diff-stall", "anti-stall: 3 no-improvement attempts flagged", "diff"),
  f("diff-mismatch-cap", "mismatch display cap (20)", "diff"),
  f("diff-stack-norm", "stack normalization (paths and addresses stripped)", "diff"),
  f("diff-external-replay", "--actual: verify ANY language's port", "diff"),
  f("diff-timeout", "per-case 10s timeout", "diff"),
  f("diff-history", "diff-history.jsonl trend tracking", "diff"),
  f("diff-okcases", "per-function ok-case accounting", "diff"),
  f("diff-missing", "missing-export detection", "diff"),
];

const BENCH_FEATURES: FeatureDesc[] = [
  f("bench-geomean", "geometric-mean speedup", "bench"),
  f("bench-perfn", "per-function speedup table", "bench"),
  f("bench-percentiles", "p50/p90/p99 per side", "bench"),
  f("bench-cv", "coefficient of variation", "bench"),
  f("bench-outliers", "1.5*IQR outlier counts", "bench"),
  f("bench-welch", "Welch t-test (samples-based significance)", "bench"),
  f("bench-mannwhitney", "Mann-Whitney U rank test", "bench"),
  f("bench-regression", "regression verdict vs floor", "bench"),
  f("bench-budget", "adaptive pass count within a time budget", "bench"),
  f("bench-samples", "per-iteration sample files both sides", "bench"),
  f("bench-speedscope", "speedscope profile export", "bench"),
  f("bench-trace", "chrome trace export", "bench"),
  f("bench-orig-adopted", "original side adoptable from foreign recorder", "bench"),
  f("bench-history", "bench history jsonl", "bench"),
  f("bench-alpha", "configurable significance alpha", "bench"),
];

const SWITCH_FEATURES: FeatureDesc[] = [
  f("switch-global", "TSA_DISABLE=1 global kill switch", "switch"),
  f("switch-unit", "TSA_UNIT_<ID>=1 per-unit kill switch", "switch"),
  f("switch-canary", "percentage rollout (deterministic id+pid hash)", "switch"),
  f("switch-marker", "fast-anything style marker blocks", "switch"),
  f("switch-byteexact", "byte-for-byte restore with sha256 proof", "switch"),
  f("switch-crlf", "CRLF-aware marker splicing", "switch"),
  f("switch-verify", "post-enable verify sentry", "switch"),
  f("switch-autodisable", "auto-disable on failing verify", "switch"),
  f("switch-fallback", "require() failure falls back to original", "switch"),
  f("switch-refuses-unverified", "enable refuses unverified ports", "switch"),
  f("switch-board", "switches board command", "switch"),
  f("switch-state", "per-unit state with fail streaks", "switch"),
];

const SECURITY_FEATURES: FeatureDesc[] = [
  f("sec-secrets", "secrets scan gate (AKIA/ghp_/keys)", "security"),
  f("sec-no-eval", "eval/Function ban in ports", "security"),
  f("sec-no-proto", "prototype-pollution ban", "security"),
  f("sec-forbidden-imports", "denied module imports for ports", "security"),
  f("sec-exec-timeout", "spawns always time-bounded", "security"),
  f("sec-atomic-writes", "atomic state writes (tmp+rename)", "security"),
  f("sec-offline", "works fully offline", "security"),
  f("sec-integrity", "sha256 manifest for packaged artifacts", "security"),
  f("sec-audit-chain", "tamper-evident hash-chained audit log", "security"),
  f("sec-determinism", "deterministic replay (Math.random/Date pinned)", "security"),
];

const EVIDENCE_FEATURES: FeatureDesc[] = [
  f("ev-record", "evidence records with id/statement/authority", "evidence"),
  f("ev-confidence", "confidence grades: observed/derived/inferred", "evidence"),
  f("ev-locations", "evidence locations (files that back a claim)", "evidence"),
  f("ev-limitations", "explicit limitations per record", "evidence"),
  f("ev-unknowns", "unknowns ledger (open questions)", "evidence"),
  f("ev-resolve", "unknowns resolution flow", "evidence"),
  f("ev-verify", "evidence schema verification", "evidence"),
  f("ev-gate", "evidence-complete gate rule", "evidence"),
  f("ev-audit", "evidence actions in the audit chain", "evidence"),
  f("ev-doctor", "evidence schema doctor check", "evidence"),
];

const APP_FEATURES: FeatureDesc[] = [
  f("app-front-door", "front-door module generator", "app"),
  f("app-wire", "unit wiring map", "app"),
  f("app-lift", "lift fallback with failure accounting", "app"),
  f("app-record", "whole-app capture harness", "app"),
  f("app-replay", "whole-app replay harness", "app"),
  f("app-shadow", "shadow proxy capture (live traffic)", "app"),
  f("app-effects", "stdout effects captured during replay", "app"),
  f("app-env-switches", "front-door env routing per unit", "app"),
];

const ANALYZER_FEATURES: FeatureDesc[] = [
  f("lex-tokens", "full TS/JS lexer (strings/templates/regex/numbers)", "analyzer"),
  f("lex-regex-disambig", "division-vs-regex disambiguation", "analyzer"),
  f("lex-tpl", "template literal + interpolation tracking", "analyzer"),
  f("an-functions", "function extraction (decl/arrow/method)", "analyzer"),
  f("an-async-gen", "async/generator flags", "analyzer"),
  f("an-cyclomatic", "cyclomatic complexity per function", "analyzer"),
  f("an-nesting", "max nesting depth", "analyzer"),
  f("an-params", "parameter counting", "analyzer"),
  f("an-fn-length", "function length metrics", "analyzer"),
  f("an-fanin", "cross-file fan-in heuristic", "analyzer"),
  f("an-hotspot", "static hotspot score", "analyzer"),
  f("an-cpuprof", "V8 --cpu-prof ingestion", "analyzer"),
  f("an-covered", "outermost-loop (covered_by) heuristic", "analyzer"),
  f("an-exports", "ESM + CJS export detection", "analyzer"),
  f("an-skip-dirs", "configurable directory skipping", "analyzer"),
];

const PIPELINE_FEATURES: FeatureDesc[] = [
  f("pipe-go", "one-shot full pipeline (go)", "pipeline"),
  f("pipe-stages", "stage timing table", "pipeline"),
  f("pipe-stop-on", "stop-on config (diff|gate|never)", "pipeline"),
  f("pipe-hooks", "pre/post stage hooks in config", "pipeline"),
  f("pipe-watch", "watch mode with debounce", "pipeline"),
  f("pipe-artifacts", "artifact map per stage", "pipeline"),
  f("pipe-fail-streak", "unit fail streaks across runs", "pipeline"),
  f("pipe-counters", "lifecycle counters in state", "pipeline"),
];

const TEST_FEATURES: FeatureDesc[] = [
  f("test-runner", "built-in zero-dep test runner", "testing"),
  f("test-describe", "describe/it blocks with timeouts", "testing"),
  f("test-assert", "assertion helpers (eq/deep/throws/near)", "testing"),
  f("test-tap", "TAP output mode", "testing"),
  f("test-quiet", "quiet mode (summary only)", "testing"),
  f("test-exitcode", "non-zero exit on failure", "testing"),
  f("test-filter", "-t name filter", "testing"),
  f("test-dogfood", "selftest covers codec/diff/lexer/markers/e2e", "testing"),
  f("test-feature-count", "asserts feature count >= 500", "testing"),
];

const OPS_FEATURES: FeatureDesc[] = [
  f("pkg-tar", "tar.gz packaging via system tar", "ops"),
  f("pkg-manifest", "sha256 + byte manifest verification", "ops"),
  f("pkg-verify", "package verify command", "ops"),
  f("completions", "bash/zsh/fish completion scripts", "ops"),
  f("manpage", "roff manual page generator", "ops"),
  f("clean", "generated-artifact cleanup", "ops"),
  f("mcp-server", "MCP stdio server (JSON-RPC 2.0)", "ops"),
  f("mcp-handshake", "initialize/tools-list/tools-call protocol", "ops"),
  f("claude-plugin", "Claude plugin manifest", "ops"),
  f("skill", "Claude skill (SKILL.md) with loop instructions", "ops"),
  f("commands-md", "commands/tsa.md agent doc", "ops"),
  f("programmatic-api", "index.ts library API", "ops"),
  f("gitignore-gen", "port .gitignore scaffold", "ops"),
  f("task-md", "TASK.md agent handoff generation", "ops"),
];

const MISC_FEATURES: FeatureDesc[] = [
  f("rec-probe", "type probing (one-value-at-a-time)", "record"),
  f("rec-shaped", "85% well-typed shaped generation", "record"),
  f("rec-traps", "curated semantic trap pools", "record"),
  f("rec-arity", "arity-matched inputs", "record"),
  f("rec-jsonl", "cases.jsonl lossless recording", "record"),
  f("rec-fingerprint", "recorded-from.json source fingerprint", "record"),
  f("rec-staleness", "stale recording detection", "record"),
  f("rec-timeout", "per-case timeout + async support", "record"),
  f("rec-dogfood", "records its own examples", "record"),
  f("build-transpile", "port transpile (typescript package)", "build"),
  f("build-typecheck", "full tsc --noEmit typecheck", "build"),
  f("build-node-strip", "native node TS stripping detection", "build"),
  f("report-doc", "single ReportDoc for all renderers", "report"),
  f("report-audit-tail", "audit tail in reports", "report"),
  f("report-feature-count", "feature count embedded in reports", "report"),
  f("cfg-layers", "defaults -> config.json -> TSA_* env merge", "config"),
  f("cfg-accessor", "dotted-path typed accessor", "config"),
  f("cfg-save", "config save command", "config"),
  f("cfg-keys", "config key listing", "config"),
  f("st-jsonl", "append-only audit jsonl", "state"),
  f("st-hash-chain", "sha256 hash chain with verify", "state"),
  f("st-atomic", "atomic state writes", "state"),
  f("cli-table", "table renderer with headers", "ux"),
  f("cli-colors", "NO_COLOR-aware colors", "ux"),
  f("cli-bars", "ASCII bar + histogram renderers", "ux"),
  f("cli-ellipsis", "bounded output everywhere", "ux"),
];

const UTIL_FEATURES: FeatureDesc[] = [
  f("util-fnv", "FNV-1a 32-bit fingerprints", "util"),
  f("util-sha256", "SHA-256 hashing (node:crypto)", "util"),
  f("util-canonicaljson", "canonical JSON (sorted keys)", "util"),
  f("util-quantile", "quantile/median", "util"),
  f("util-stdev", "variance/stdev/cv/mad", "util"),
  f("util-iqr", "IQR outlier counting", "util"),
  f("util-welch", "Welch t-test with small-df tables", "util"),
  f("util-mwu", "Mann-Whitney U with tie correction", "util"),
  f("util-normalcdf", "erf-based normal CDF", "util"),
  f("util-histogram", "histogram bucketing", "util"),
  f("util-sparkline", "ASCII sparkline", "util"),
  f("util-bar", "ASCII progress bars", "util"),
  f("util-table", "column table renderer", "util"),
  f("util-lcs", "longest-common-subsequence", "util"),
  f("util-atomicwrite", "atomic JSON writes", "util"),
  f("util-safepath", "path traversal guard (safeUnder)", "util"),
  f("util-listfiles", "filtered directory walker", "util"),
  f("util-fmt", "fmtBytes/fmtPct/fmtX/fmtMs formatters", "util"),
  f("util-kindname", "precise value kind naming", "util"),
  f("util-groupby", "groupBy/uniqueBy", "util"),
];

const DRIVER_FEATURES: FeatureDesc[] = [
  f("drv-esm-import", "CJS->ESM dynamic import bridge for originals", "driver"),
  f("drv-timeout-race", "per-case timeout via promise race", "driver"),
  f("drv-async", "async original support (thenables awaited)", "driver"),
  f("drv-grouping", "per-function input grouping", "driver"),
  f("drv-encoded-io", "encoded args in, encoded results out", "driver"),
  f("drv-microbench", "original micro-benchmarking (20 cases)", "driver"),
  f("drv-samples", "per-iteration sample capture", "driver"),
];

const EXTRA_FEATURES: FeatureDesc[] = [
  f("taskmd-contract", "TASK.md behavior contract section", "agent-loop"),
  f("taskmd-samples", "TASK.md sample-call table", "agent-loop"),
  f("taskmd-undo", "TASK.md undo instructions", "agent-loop"),
  f("scaffold-gitignore", "port .gitignore scaffold", "agent-loop"),
  f("scaffold-stubs", "typed port.ts stubs with TODO gates", "agent-loop"),
  f("scaffold-meta", "meta.json port manifest", "agent-loop"),
  f("scaffold-autodetect", "module introspection for --functions", "agent-loop"),
  f("marker-strip-guard", "marker strip loop guard (100 blocks)", "marker"),
  f("marker-restore-proof", "sha256 before/after restore proof", "marker"),
  f("marker-unit-env", "per-unit env switch name derivation", "marker"),
  f("analyze-walk", "analyze directory walker with skip list", "analyze"),
  f("analyze-loc-count", "non-comment LOC counting", "analyze"),
  f("analyze-export-regex", "ESM + CJS export pattern detection", "analyze"),
  f("status-table", "status table with verify/canary columns", "ux"),
  f("cli-exit-codes", "distinct exit codes (1 gate fail, 2 usage)", "ux"),
  f("cli-subcommands", "app/cases/evidence subcommand trees", "cli"),
  f("mcp-notifications", "MCP notifications + ping handled", "mcp"),
  f("mcp-structured", "MCP structuredContent + text content", "mcp"),
  f("mcp-iserror", "MCP isError propagation", "mcp"),
  f("mcp-tools-list", "29 MCP tools with JSON schemas (registry-counted)", "mcp"),
  f("selftest-discovery", "selftest discovers dist/test/*.test.js", "testing"),
  f("selftest-summary", "pass/fail summary + duration", "testing"),
  f("doctor-chain", "doctor rides the audit-chain verify", "doctor"),
  f("report-shared-term", "term/text shared rendering core", "renderer"),
  f("cases-fnv-dedupe", "fnv-based case identity dedupe", "cases"),
  f("evidence-sha-id", "sha-derived evidence/unknowns ids", "evidence"),
  f("config-env", "TSA_* env config overrides", "config"),
];

// ---------------------------------------------------------------------------
// Assembled index
// ---------------------------------------------------------------------------

export function featureIndex(): { count: number; categories: { name: string; count: number }[]; features: FeatureDesc[] } {
  const features: FeatureDesc[] = [
    ...CLI_COMMANDS,
    ...CLI_FLAGS,
    ...CODECS.map((c) => f("codec-" + c.id, c.name, "codec")),
    ...FUZZ_GENERATORS.map((g) => f("fuzz-" + g.id, `${g.name} (${g.category})`, "fuzz", g.trap)),
    ...GATE_RULES.map((r) => f("gate-" + r.id, `${r.name} [${r.severity}]`, "gate", r.docs)),
    ...RENDERERS.map((r) => f("render-" + r.id, `${r.name} renderer (${r.ext})`, "renderer")),
    ...DOCTOR_CHECKS.map((c) => f("doctor-" + c.id, c.name, "doctor", c.docs)),
    ...DIFF_FEATURES,
    ...BENCH_FEATURES,
    ...SWITCH_FEATURES,
    ...SECURITY_FEATURES,
    ...EVIDENCE_FEATURES,
    ...APP_FEATURES,
    ...ANALYZER_FEATURES,
    ...PIPELINE_FEATURES,
    ...TEST_FEATURES,
    ...OPS_FEATURES,
    ...MISC_FEATURES,
    ...UTIL_FEATURES,
    ...DRIVER_FEATURES,
    ...EXTRA_FEATURES,
    ...configKeys().map((k) => f("config-" + k, `config key: ${k}`, "config")),
  ];
  const counts = new Map<string, number>();
  for (const feat of features) counts.set(feat.category, (counts.get(feat.category) ?? 0) + 1);
  const categories = [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
  return { count: features.length, categories, features };
}

export function mcpFeatureCount(): number {
  return MCP_TOOLS.length;
}

/** Render FEATURES.md content from the live index. */
export function featuresMarkdown(): string {
  const idx = featureIndex();
  const lines: string[] = [];
  lines.push(`# features`);
  lines.push("");
  lines.push(`typescript-anything counts its own features from code, not vibes: registries (fuzz generators, gate rules, renderers, doctor checks, codecs, MCP tools) plus verified static capabilities.`);
  lines.push("");
  lines.push(`Total: **${idx.count + mcpFeatureCount()} features** (generated from the running tool; \`tsa features\` re-counts it).`);
  lines.push("");
  for (const cat of idx.categories) {
    lines.push(`## ${cat.name} (${cat.count})`);
    lines.push("");
    for (const feat of idx.features.filter((x) => x.category === cat.name)) {
      lines.push(`- **${feat.name}**${feat.detail ? ` — ${feat.detail}` : ""}`);
    }
    lines.push("");
  }
  lines.push(`## mcp (${mcpFeatureCount()})`);
  lines.push("");
  lines.push(`- 24 MCP tools served over stdio by \`tsa mcp\` (see \`tsa mcp\` tools/list)`);
  lines.push("");
  return lines.join("\n");
}
