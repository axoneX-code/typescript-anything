# 2.0.0 — the advanced edition

532 machine-counted features (`tsa features` re-counts them; the selftest asserts >= 500). 32/32 selftests pass, including two end-to-end pipelines on `examples/stringUtils` (555/555 cases matched; enable -> disable byte-identical with sha256 proof).

## New in 2.0.0

- **Registry-driven core.** Every extensibility surface is a registry with the same shape: 60 fuzz generators, 40 gate rules, 13 report renderers, 25 doctor checks, 25 codecs, 29 MCP tools, 62 config keys — all counted from live code by `tsa features`.
- **Fuzzing engine** (`tsa fuzz`): 60 adversarial generators (astral plane, lone surrogates, İstanbul, -0, denormals, DST dates, sparse holes, throwing getters, regex shapes...), deterministic seeding, type-shaped onto probed signatures, encoded through the lossless codec, mergeable into the corpus.
- **Codec v2**: adds `$ab` (ArrayBuffer/SharedArrayBuffer), `$dv` (DataView), `$url`/`$urlq`, `$args`, `$ctor` (class shapes), `$weak`, `$trunc` (depth/breadth guards), `$getter` (throwing getters recorded instead of crashing the encoder), normalized error stacks with cause chains; `$utf16` now preserves astral pairs correctly (unit-wise code units).
- **Statistics bench**: per-side percentiles (p50/p90/p99), CV, IQR outliers, Welch t-test on per-iteration samples (significance stars), geometric mean, regression verdict vs a configurable floor, speedscope + chrome-trace exports.
- **Gate v2 (40 rules)**: the v1 six checks plus typecheck, cases-minimum/per-fn, known-diffs/stall, hygiene rules (no eval/console/fs/dynamic require/forbidden imports), complexity family (cyclomatic, nesting, fn length, params, no-any budget), security (secrets scan, prototype pollution), ops (license/readme/changelog/package/engines/deps), integrity (marker round-trip, kill-switch presence, reproducible double-compile build, evidence completeness), every threshold config-gated.
- **Switches & rollout**: per-unit env kill switches (`TSA_UNIT_<ID>=1`), percentage canary with deterministic id+pid routing (`tsa canary`), sha256-before-enable baselines, `tsa verify` sentry with auto-disable, `tsa switches` board.
- **Evidence discipline** (rea-style): records with confidence grades (observed/derived/inferred), authority, locations, limitations; an unknowns ledger with resolution flow; schema verification in doctor and gate.
- **Hash-chained audit**: every meaningful transition appends to `.tsa/audit.jsonl` (prevHash + sha256 chain); `tsa audit --verify` recomputes it; doctor rides along.
- **State & config**: `.tsa/state.json` (atomic writes, unit fail streaks, lifecycle counters), 62-key merged config with `TSA_*` env overrides and a dotted-path accessor.
- **Whole-app mode**: `tsa app front-door|wire|lift|record|replay` and `tsa shadow` (live proxy capture that compares live traffic against the port without ever returning the port's result).
- **Reports**: 13 renderers (term, text, json, jsonl, markdown, single-file HTML with inline SVG charts, SARIF 2.1.0, JUnit, CSV, Mermaid, GraphViz dot, speedscope, chrome trace), `--all-formats`, plus the per-port REPORT.md.
- **Analyzer v2**: a real TS/JS lexer (template literals, regex-vs-division, bigints) feeding function facts — complexity, nesting, params, loops; `module.exports = { ... }` shorthand detection; hotspot scan with V8 `--cpu-prof` ingestion and the outermost-loop heuristic.
- **Pipeline & watch**: `tsa go` (stage table, stop-on, hooks), `tsa watch` (debounced re-runs), `tsa cases list|stats|dedupe|merge`, `tsa init`, `tsa clean`, `tsa config --keys|--set|--get`.
- **Distribution**: `tsa package` (tar.gz + sha256 manifest + verify), `tsa completions --shell bash|zsh|fish`, `tsa man` (roff), `tsa selftest` (built-in runner, TAP mode), MCP server grown to 29 tools, programmatic API (`dist/index.js`).
- **Determinism**: record/replay drivers pin Math.random and Date.now behind a seed, so pseudo-random originals record reproducibly.
- **Examples**: `examples/stringUtils` — a 9-function unicode-trap-laden original with its typed port (Turkish casing, money grouping, graphemes, UTF-16 lengths, CSV quoting) plus `npm run demo` proving the loop end-to-end in a temp workspace.

# 1.x — intermediate

First public cut: a working proof, not a finished product. 15/15 tests pass.

- The loop, per unit: `analyze → bridge → record → write port.ts → diff → bench → gate → enable`. The original stays in place; `TSA_DISABLE=1` is the kill switch, `tsa disable` restores the original file byte-for-byte.
- `analyze <path>`: static scan for portable function units (`export function`, `export const =`, `module.exports.` / `exports.`) across `.js/.mjs/.cjs/.ts` files, skipping `node_modules`, `.git`, `.tsa`.
- `bridge --id N --module F`: scaffolds `.tsa/ports/N/` with `port.ts` stubs, `meta.json`, a `TASK.md` handoff prompt, and a port `.gitignore` ("commit the port, skip the rest").
- `record`: type-probing (each argument position tried with string/number/boolean/array/object/null candidates) feeding ~85% well-typed / ~15% random-JSON case generation, plus one-parameter-at-a-time semantic traps (numeric edges, unicode traps, empty containers); writes `cases.jsonl`, a SHA-256 `recorded-from.json` fingerprint, and `bench-orig.json` (mean ns/call) — with a 10s per-case timeout.
- Foreign recordings: `record <id> --adopt cases.jsonl --lang java [--bench bench.json] [--sources …]` adopts behavior recorded from any language's driver. Proven on Ghidra's `DataConverter`: 4112 JVM-recorded cases; TypeScript port and Rust port both verified 4112/4112.
- `diff`: replays every recorded case — both-sides-threw or encoded-equal semantics; preserved object key order (`--ignore-key-order` to relax); float-only relative tolerance (`--float-tolerance`); `known-diffs.jsonl` with mandatory reasons and stale-entry reporting; up to 20 mismatches shown; stall detection after 3 no-improvement attempts; recording-freshness warnings; and `--actual results.jsonl` to verify any language's port via an external replay driver.
- `bench <id> [--budget MS]`: port timings vs the original's recorded timings, per-function and geometric-mean speedup.
- `gate <id>`: compile, no-TODO, size ≤ 3× original LOC + 50, fresh SHA-256 fingerprint, API completeness, behavior diff (including ≥ 1 successful case per function); bench advisory; non-zero exit on failure with fix hints.
- `enable`/`disable`: marker-block swap (`// >>> typescript-anything: <id> >>>` … `// <<<`) in the original CommonJS file, honoring `TSA_DISABLE=1` with a try/catch fallback to the original; enable refuses unverified ports (`--force` to override); disable strips the block byte-for-byte (CRLF-aware).
- `report`, `status`, `doctor`, `task`: `REPORT.md` summary, port overview (recorded/diff/speedup/enabled), environment check (node, typescript, git, java, python3, cargo), and the `TASK.md` handoff printout.
- Lossless JSON codec as the package `main` export: markers `$undefined`, `$num` (NaN/±Infinity/-0), `$bigint` (beyond ±2^53), `$utf16` (lone surrogates), `$map`, `$set`, `$date`, `$bytes` (Uint8Array — e.g. a put-style function's mutated array), `$buffer`, `$typed`, `$regexp`, `$error`, `$cycle`, `$function`, `$symbol`, and the `$object` escape for marker-colliding plain objects; object key order preserved.
- MCP server over stdio (`tsa mcp`): JSON-RPC 2.0, newline-delimited, no SDK — the CLI loop mirrored as tools (`tsa_analyze`, `tsa_bridge`, `tsa_record`, `tsa_diff`, `tsa_bench`, `tsa_gate`, `tsa_enable`, `tsa_disable`, `tsa_report`, `tsa_status`, `tsa_doctor`).
- Agent packaging: `.mcp.json`, Claude skill (`skills/typescript-anything/SKILL.md`), slash command (`commands/tsa.md`), and `.claude-plugin/` manifest + marketplace entry.
- Node >= 18, single runtime dependency (`typescript`, for transpiling ports), MIT license.
