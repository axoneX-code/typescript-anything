# typescript-anything

**Rewrite any app's logic in TypeScript, one verified unit at a time. Proof, not vibes.**

Record the original's real behavior, let an agent (or a human) write the typed TypeScript port, replay every recorded case, diff byte-for-byte, bench with real statistics, gate through 40 rules — and only then swap the port in, with per-unit runtime kill switches and a byte-exact undo.

```
analyze -> bridge -> record -> write port.ts -> build -> diff -> bench -> gate -> enable -> verify
```

Every original stays in place. `TSA_DISABLE=1` is the global kill switch; `TSA_UNIT_<ID>=1` kills one unit; `tsa disable <id>` restores the original file byte-for-byte (sha256-verified).

> v2.0.0 — 532 machine-counted features (`tsa features` re-counts them from the live registries). See [FEATURES.md](FEATURES.md).

## Why

AI agents port code confidently and incorrectly. The only honest way to let them rewrite a codebase is to make the ORIGINAL's behavior the contract:

1. **record** — probe the original's accepted argument types, then run it on a corpus of shaped values plus 60 adversarial generators (astral emoji, lone surrogates, İstanbul casing, -0, denormals, DST dates, sparse holes, throwing getters, regex shapes). Everything lands in a lossless `cases.jsonl` (25-codec format: NaN/-0/±Infinity, BigInt, Date, RegExp, Map/Set, TypedArrays, ArrayBuffer, URL, cycles, throwing getters, key order).
2. **port** — the scaffolded `port.ts` comes with a TASK.md contract: input/output samples, the exact thrown-error messages, and the size ceiling (3x original LOC + 50).
3. **diff** — replay every case against the port. Byte-level comparison with float-only relative tolerance, `--ignore-key-order` when semantics allow it, a known-diffs ledger that REQUIRES a written reason, anti-stall detection after 3 no-improvement attempts, and `--actual` to verify a port written in ANY language (a Rust binary replaying the same cases is just as provable).
4. **bench** — per-function percentiles (p50/p90/p99), coefficient of variation, IQR outliers, Welch t-test on per-iteration samples, geometric-mean speedup, regression verdict.
5. **gate** — 40 rules: compile, typecheck, API completeness, minimum cases, per-fn coverage, clean diff, no stale known-diffs, no stall, fresh recording fingerprint, TODO-free, no eval, no console, no fs, forbidden imports, size, cyclomatic/nesting/params limits, no-any budget, bench floor, determinism, secrets scan, prototype pollution, marker integrity, kill-switch presence, reproducible build (double-compile hash), evidence completeness.
6. **enable** — marker-block swap in the original file (fast-anything style), honoring three kill switches, with optional percentage canary. `disable` strips the block and PROVES the file restored to its exact original bytes.
7. **verify** — the post-enable sentry: re-replay fresh, check markers, auto-disable a unit that fails.

## Install

```bash
npm install typescript-anything      # node >= 18; the only dependency is the typescript compiler
npx tsa help
```

## The 60-second loop

```bash
tsa scan src --cpu-prof profile.cpuprofile   # find the hot unit (or: tsa analyze src)
tsa bridge --id slugify --module src/slug.js
tsa record slugify                           # 200+ cases, fingerprints, original timings
# ...write .tsa/ports/slugify/port.ts (the TASK.md there is the agent handoff)
tsa build slugify --typecheck && tsa diff slugify
tsa bench slugify && tsa gate slugify        # 40 rules must pass
tsa enable slugify                           # verified swap-in (TSA_DISABLE=1 undoes a run)
tsa verify slugify                           # sentry re-check
```

Run the whole thing on the bundled example (temp workspace, nothing to clean up):

```bash
npm run demo        # 555/555 cases matched, gate PASS, enable->disable byte-identical
npm test            # 32 selftests, including two end-to-end pipelines
```

## Safety model

| Layer | Mechanism |
| --- | --- |
| Before enable | gate refuses unverified ports (diff must be clean; gate must pass) |
| At runtime | `TSA_DISABLE=1` (all units), `TSA_UNIT_<ID>=1` (one unit), canary % rollout |
| On failure | require() errors fall back to the original inside the shim; `tsa verify` auto-disables |
| Undo | `tsa disable <id>` — marker stripped, sha256 proof the file is byte-identical |
| Audit | every action lands in a hash-chained `.tsa/audit.jsonl` (tamper-evident) |
| Evidence | rea-style records: statement + confidence (observed/derived/inferred) + authority + limitations; open questions live in an unknowns ledger |

## Adversarial corpus (the 60 fuzz generators)

Strings/unicode: astral emoji, BOM, İstanbul dotless-i, combining marks, RTL runs, zero-width joins, lone surrogates, NFC/NFKD, CRLF/CR/LF, U+2028/29, NUL bytes, control chars, fullwidth, ligatures, math alphanumeric, multi-char case folds, XML entities, URL encodings...
Numbers: -0, NaN, ±Infinity, 2^53 edges, 0.1+0.2, 1e21/1e-7 switches, denormals, overflow, parseInt/parseFloat weirdness, banker-ish rounding traps, hex literals, ±2^63 BigInts...
Dates: DST boundaries, epoch edges, year 9999, leap days, Feb-29-non-leap, ISO offsets (+05:45, +14:00), pre-epoch, 275760 limit, invalid dates.
Structures: sparse holes, frozen objects, throwing getters, Symbol keys, deep nesting, wide objects, self-cycles, null-prototype, mixed arrays, 50k-element arrays.
Regex/misc: backreference sources, catastrophic shapes, `\p{...}` classes, legacy-arguments shapes, CSV quoting, markdown/injection strings.

`tsa generators` lists all 60 with their traps.

## Reports

`tsa report --all-formats` renders the same verification data 13 ways: terminal, plain text, JSON, JSONL, Markdown, single-file HTML (inline SVG charts), SARIF 2.1.0, JUnit XML, CSV, Mermaid, GraphViz dot, speedscope, chrome trace.

## Whole-app mode

- `tsa app front-door` — a module your entry requires: every unit call routes through port-vs-original with kill switches and a lift fallback counter.
- `tsa shadow <id>` — wraps the ORIGINAL so live traffic is silently replayed against the port; mismatches are logged, never returned.
- `tsa app wire` / `tsa app lift` — the wiring map and fallback accounting.

## Agents

- MCP server: `tsa mcp` — 29 tools over stdio (`tsa_analyze`, `tsa_record`, `tsa_diff`, `tsa_gate`, `tsa_enable`, `tsa_evidence_add`, ...). `.mcp.json` is pre-wired.
- Claude skill in `skills/`, plugin in `.claude-plugin/`, agent doc in `commands/tsa.md`.
- TASK.md per port is the complete handoff: contract, samples, undo instructions, size ceiling.

## Foreign-language ports

`tsa record <id> --adopt cases.jsonl --lang java --bench bench.json --sources A.java,B.java` adopts a recording from ANY runtime's driver; `tsa diff <id> --actual results.jsonl` verifies an external replay against it. The recorded behavior is the contract, whatever language the port is written in.

## Configuration

62 tunable keys, three layers: built-in defaults -> `.tsa/config.json` -> `TSA_*` env overrides. `tsa config --keys` lists every one.

## Development

```bash
npm run build      # tsc, strict mode
npm test           # 32 tests: codec, lexer, statistics, fuzz, markers, gates, 2 e2e pipelines
npm run mcp-smoke  # MCP handshake check
```

Zero runtime dependencies beyond the TypeScript compiler (used to build ports). Works offline. Ships its own test runner (`tsa selftest`), completions (`tsa completions --shell zsh`), a man page (`tsa man`), and a reproducible packager (`tsa package` + sha256 manifest).

## License

MIT. Inspired by the record/replay/diff/gate/kill-switch methodology of rust-anything and fast-anything, and the evidence discipline of rea.
