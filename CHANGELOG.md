# Changelog

All notable changes to **typescript-anything** are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); the project adheres to [Semantic Versioning](https://semver.org/).

## [4.0.0] — 2026-11-23 — The Platform Edition

### Added
- **12 new advanced categories — 220 new modules, 425 modules / 1,725 machine-counted features total across 24 categories**, all verified live via `ta features count` and asserted in CI:
  - `ai` (18) — agent harness & task envelopes, prompt library, sha256-addressed evidence store, unit contracts, knowledge graph with DOT export, Codex/Claude-Plugin/Cursor adapters, MCP client driver, token budgets.
  - `mcp` (12) — streamable HTTP transport with SSE, tool JSON-Schema validation, resource/prompt registries, progress notifications, OAuth descriptor, rate limits, audit log, conformance self-test.
  - `kill` (14) — per-unit env kill switches (`TA_UNIT_<NAME>=original|port`), gradual rollout over hash cohorts, circuit breaker with half-open probes, canary compare, rollback store, shadow traffic, freeze button, flap guard, `TA_KILL_ALL`.
  - `swap` (12) — import rewriter with dry-run, byte-exact marker restore, package `exports` map generator, alias shims, conditional load, freeze bundles, version pins, peer policy.
  - `state` (12) — atomic typed store, cross-process lockfile with stale detection, schema migrations with rollback, content-addressed cache, snapshots, remote sync, GC, sha256 checksums, jq-lite query.
  - `observ` (14) — JSONL structured logging with secret redaction, counters/gauges/histograms, span tracer, OTLP shim, Prometheus exposition, alert rules, logs tail, crash reporter.
  - `interop` (16) — napi `.d.ts` declaration generation, wasm loader + bindgen ABI decoding, `fa_call`/`fa_free`-style C ABI bridge, Deno FFI, struct layout calculator, safe DataView accessors, ABI symbol versioning, prebuilt cache.
  - `profile` (14) — `.cpuprof` parsing with self-time attribution, hotspot ranking, fast-anything-style `covered_by` ≥90% hot-path rule, call trees, flame summaries, heap summaries, event-loop lag, startup cost.
  - `pm` (10) — npm/pnpm/yarn/bun/deno lockfile adapters plus python/uv, rust/cargo, go, JVM/maven recording bridges — record/replay proof beyond JavaScript — and cross-PM lockfile drift gates.
  - `fw` (16) — React/Next/Vue/Svelte/Astro/Remix/Express/Fastify/Nest/Electron/Turborepo/monorepo/Vite/edge/Node-lib analyzers; Storybook stories as replay corpus.
  - `ci` (12) — GitHub Actions / GitLab CI / pre-commit / husky / Dockerfile generators, release flow with provenance, matrix strategy, cache policy, SARIF upload, CI runner detection, flake quarantine, npm publish guard.
  - `docs` (14) — TSDoc API docs, verified tutorials and examples, conventional-commit changelog, ADR store, compat table, FAQ, feature index, mermaid diagrams, static badges, tiny SSG site, RSS/Atom feed, README score, glossary.
- **Category additions to the original 12**: AbortSignal/stream-chunk/iterator-helper/Intl.Segments/finalization/Temporal-lite codecs; process-metrics/fd-snapshot/signal-capture/network-shape recording; gzip-bomb/ReDoS-budget/calendar-edges/intl-segments/module-specifier/error-subclass fuzzing; budget-assert/format/exports-policy/node-API-allowlist/NAPI-compat/docs-freshness gates; throughput/tail-latency/startup/memory-ceiling benches; decorator-strip/class-fields/getter/module-shape/arity/generic-hoist port transforms; electron/wasm-edge/container/ssh runtimes; zed/neovim/cursor/copilot/codespaces/devpod editor adapters; watch-tree/glob-filter/dep-invalidate/snapshot-restore; tar-safety/zip-slip/symlink-escape/timing-safe/env-allowlist/header-inject security; OTel-dump/prometheus/svg-timeline/gh-annotations reporters.
- **Extension points now total**: 25 codecs, 103 checks, 93 corpora, 11 diff rules, 52 reporters, 31 port transforms, 7 runtimes, **155 commands**, 39 analyzers.
- CI workflow matrix extended to node 18/20/22/24; issue/PR templates.

### Fixed
- Engine-wide strict-mode typecheck: 452 pre-existing errors resolved (extensionless imports, implicit-any, restored v2 hub surface) — `tsc --noEmit` is now clean.
- Command-name collisions in the registry (`plan`, `prompts`) resolved (`ai-plan`, `ai-prompts`).

### Changed
- Version 4.0.0. Module contract unchanged — all 425 modules remain fully backwards-compatible with the v3 contract (`docs/module-contract.md`).

## [3.0.0] — 2026-11-22 — The Module Edition

### Added
- **Module registry architecture**: 205 self-describing modules in 12 categories (`codecs`, `record`, `diff`, `fuzz`, `gate`, `bench`, `port`, `runtime`, `adapters`, `watch`, `security`, `report`), each declaring a machine-countable feature catalog — **838 features total**, verified live via `ta features count` and asserted in CI.
- **Core pipeline**: `init`, `analyze`, `record`, `port`, `replay`, `diff`, `gate`, `bench`, `fuzz`, `shadow`, `report`, `watch`, `doctor`, `revert`, `ci`, `modules`, `features`, `version` — plus 83 module-provided commands (MCP server, SARIF/JUnit emitters, runtime matrix, git checkpoints, concurrency self-tests…).
- **Lossless codecs**: undefined/NaN/±Infinity/-0, BigInt, Date, RegExp (u/v flags, sticky lastIndex), Map/Set, typed arrays (BigInt64), ArrayBuffer/DataView, symbols (registry revival), error cause chains, sparse arrays with holes, cycles via path refs, truncation markers, escaped reserved keys — plus 18 exotic plugin codecs (prototype tags, property descriptors, URL/URLSearchParams, Intl.Locale, blob metadata, arguments objects, class private-field metadata…).
- **Tolerance diffing**: float relative epsilon, NaN/-0 policies, unicode NFC/NFD/NFKC/NFKD, order-insensitive Map/Set multisets, structural recursion with cycle tolerance, byte-wise typed arrays, 16 plugin diff rules (JSON-pointer drill-down, semantic comments, known-diffs ledger with mandatory reasons, severity matrix).
- **Adversarial corpora**: 61 generators — astral emoji/ZWJ, bidi trojans, BOM/NEL/LS/PS, Turkish/German/Greek locale traps, float-print edges (denormals, 1e21, 5e-324), radix-parse traps, DST-gap and ambiguous hours, leap/epoch boundaries, regex traps and v-flag features, duplicate-key JSON, `__proto__` payloads, 300-deep structures, NaN/−0 collection keys.
- **Gate rulebook**: 37 module checks + core checks — strict typecheck, no-`any` budget, eval quarantine, secret entropy scan, license/SPDX, marker protocol integrity, export-surface parity, size budget (3× + slack), tsconfig strict matrix, coverage proxy, semver surface snapshots, node deprecations, git-clean, bench regression, throw-audit.
- **Benchmarking**: percentile statistics, bootstrap probability-of-faster with 95% CI, `--cpu-prof`/`--heap-prof` spawn-and-rank, Chrome DevTools trace export, history with regression arrows, SLA budgets, weighted op-mixes.
- **MCP server**: JSON-RPC 2.0 over stdio (`initialize`, `tools/list`, `tools/call`, `ping`), 6 evidence-aware tools, resource catalog (`ta://…`), prompt library (port-a-unit / interpret-diff / green-the-gate).
- **Reversibility**: marker protocol with byte-exact, CRLF-aware stripping; manifest-driven `ta revert`; undo stack; git checkpoints; originals never modified.
- **Module contract** for contributors with generated index and registry self-audit (`ta doctor` fails on any issue).
- 53 tests: registry integrity (≥200 modules, ≥600 features, unique ids), codec round-trips, tolerance semantics, inference regressions, full pipeline e2e.

### Fixed
- Inference exponential blowup on deeply nested evidence (depth cap + primitive-only tuple detection) — the regression that hung `ta port` on 300-deep corpora inputs.
- NaN bypassing the exact-profile policy via the `Object.is` fast path.
- Sparse-array wire shape mismatch (`$sparse` encode/decode), double-namespaced symbol revival, `$codec`/`$raw` reserved-key collisions.
- Array values decoding as objects.

### Changed
- Recording is adversarial by default: corpora round-robin into every evidence set.
- `ta gate` aggregates module checks with GitHub annotations via `ta ci`.

## [2.0.0] — 2026-11-22
- Prior single-file architecture: 532 machine-counted features, 25-codec wire format, 40 gate rules, 60 adversarial generators, enable/disable/canary with three kill switches. Superseded by the module registry.

## [1.0.0] — 2026-11-22
- Initial pipeline: record → port → replay → diff → gate → revert on the slugify dogfood target.
