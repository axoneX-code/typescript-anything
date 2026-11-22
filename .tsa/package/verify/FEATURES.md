# features

typescript-anything counts its own features from code, not vibes: registries (fuzz generators, gate rules, renderers, doctor checks, codecs, MCP tools) plus verified static capabilities.

Total: **532 features** (generated from the running tool; `tsa features` re-counts it).

## cli (82)

- **init — scaffold .tsa workspace**
- **analyze — static unit scan**
- **scan — hotspot discovery**
- **bridge — port scaffold + TASK.md**
- **record — behavior capture**
- **fuzz — adversarial corpus**
- **build — compile + typecheck the port**
- **diff — replay + compare**
- **bench — statistical timing**
- **gate — 40-rule definition of done**
- **verify — post-enable sentry**
- **go — full pipeline in one shot**
- **enable — verified swap-in**
- **disable — byte-exact restore**
- **canary — percentage rollout**
- **switches — kill-switch board**
- **status — all ports at a glance**
- **report — 13 renderers**
- **doctor — 25 environment checks**
- **cases — corpus inspection (list/stats/dedupe/merge)**
- **evidence — rea-style records (add/list/unknowns/verify)**
- **audit — hash-chained trail**
- **watch — rerun pipeline on change**
- **shadow — live capture harness generator**
- **app — whole-app mode (record/replay/front-door/wire/lift)**
- **package — tarball + sha256 manifest**
- **selftest — built-in test runner**
- **features — this machine-counted index**
- **mcp — MCP server over stdio (29 tools)**
- **completions — bash/zsh/fish**
- **man — roff manual page**
- **task — agent handoff prompt**
- **clean — remove generated artifacts**
- **config — inspect/merge config keys**
- **version**
- **help**
- **generators — list fuzz generator traps**
- **gates — list gate rule docs**
- **doctor --only — run a subset**
- **report --all-formats**
- **--json — machine output on every command**
- **--count N (record)**
- **--module <file>**
- **--fuzz (record from fuzz sources)**
- **--seed N (deterministic fuzzing)**
- **--iterations N (fuzz)**
- **--categories a,b (fuzz)**
- **--exclude id (fuzz)**
- **--merge (capture fuzz expectations)**
- **--adopt <cases.jsonl> (foreign recordings)**
- **--lang java|python|go (adopted recordings)**
- **--bench <bench.json> (adopted timings)**
- **--sources f1,f2 (adopted fingerprint)**
- **--float-tolerance T**
- **--ignore-key-order**
- **--actual <results.jsonl> (external replay)**
- **--budget MS (bench)**
- **--only id,id (gate subset)**
- **--skip id,id (gate exclusions)**
- **--force (enable unverified)**
- **--pct N (canary)**
- **--format a,b,c (report renderers)**
- **--out FILE|DIR (report target)**
- **--all-formats (render everything)**
- **--only id (doctor subset)**
- **--cpu-prof <file.cpuprofile> (scan)**
- **--top N (scan)**
- **--functions f1,f2 (bridge)**
- **--limit N (cases list)**
- **--errors (cases: only throwing cases)**
- **--apply (cases dedupe/merge writes)**
- **--statement (evidence)**
- **--confidence observed|derived|inferred**
- **--authority (evidence)**
- **--loc file (evidence location)**
- **--limit (evidence limitation)**
- **--question (unknowns)**
- **--why (unknowns)**
- **--shell bash|zsh|fish (completions)**
- **--depth N (features detail)**
- **--category <cat> (features filter)**
- **app/cases/evidence subcommand trees**

## config (67)

- **defaults -> config.json -> TSA_* env merge**
- **dotted-path typed accessor**
- **config save command**
- **config key listing**
- **TSA_* env config overrides**
- **config key: analyze.hotFanInMin**
- **config key: analyze.maxFiles**
- **config key: analyze.skip**
- **config key: app.frontDoor**
- **config key: app.liftLog**
- **config key: app.wireMap**
- **config key: bench.alpha**
- **config key: bench.budgetMs**
- **config key: bench.exportProf**
- **config key: bench.regressionFloor**
- **config key: bench.samples**
- **config key: bench.warmup**
- **config key: diff.antiFlake**
- **config key: diff.errorMessages**
- **config key: diff.floatTolerance**
- **config key: diff.ignoreKeyOrder**
- **config key: diff.showMismatches**
- **config key: diff.stackNormalize**
- **config key: evidence.maxOpenUnknowns**
- **config key: evidence.strict**
- **config key: fuzz.categories**
- **config key: fuzz.exclude**
- **config key: fuzz.iterations**
- **config key: fuzz.maxDepth**
- **config key: fuzz.seed**
- **config key: gate.bench-no-regress.min**
- **config key: gate.cases-minimum.min**
- **config key: gate.cyclomatic-max.max**
- **config key: gate.dep-allowlist.allow**
- **config key: gate.evidence-complete.min**
- **config key: gate.fn-length-max.max**
- **config key: gate.forbidden-imports.deny**
- **config key: gate.nesting-depth-max.max**
- **config key: gate.no-any-abuse.max**
- **config key: gate.no-console.max**
- **config key: gate.off**
- **config key: gate.params-max.max**
- **config key: gate.size.allowance**
- **config key: gate.size.maxGrowth**
- **config key: package.include**
- **config key: package.output**
- **config key: pipeline.hooks**
- **config key: pipeline.stages**
- **config key: pipeline.stopOn**
- **config key: record.budgetMs**
- **config key: record.count**
- **config key: record.determinism**
- **config key: record.sources**
- **config key: record.timeoutMs**
- **config key: report.formats**
- **config key: report.out**
- **config key: security.allowSymlinks**
- **config key: security.execTimeoutMs**
- **config key: switch.autoDisable**
- **config key: switch.canaryDefault**
- **config key: switch.envPrefix**
- **config key: switch.globalEnv**
- **config key: switch.markerIdPrefix**
- **config key: version**
- **config key: watch.command**
- **config key: watch.debounceMs**
- **config key: watch.ignore**

## fuzz (60)

- **Astral emoji soup with ZWJ (unicode)** — Astral-plane emoji occupy two UTF-16 code units each, so length, charAt, slice, and per-character loops count them as two, and ZWJ sequences make grapheme counting disagree with code point counting.
- **BOM-prefixed text (string)** — A leading U+FEFF is stripped by some decoders and kept by others, so byte-identical text compares unequal and hashes differently across layers.
- **Istanbul dotted-i casing (unicode)** — Turkish dotted and dotless i letters fold into each other under locale-aware casing, so naive toUpperCase and toLowerCase produce the wrong glyph and break equality checks.
- **Decomposed vs precomposed marks (unicode)** — Decomposed and precomposed forms render identically but differ in code units, so equality, length, and hashing disagree depending on when normalization ran.
- **RTL runs with bidi marks (unicode)** — Bidirectional runs reorder visually while logical positions stay fixed, so any code that assumes left-to-right positional meaning is silently wrong.
- **Zero-width chars in words (unicode)** — Invisible zero-width characters hide inside ordinary words, defeating exact matching, length checks, and deduplication that trust the visible text.
- **Lone surrogate code units (unicode)** — Unpaired surrogate code units are invalid Unicode scalars, so encodeURIComponent throws, JSON libraries choke, and UTF-8 transcoding drops or replaces them.
- **NFC composed vs raw (unicode)** — The same visible text exists in composed and decomposed forms, so equality and hashing flip depending on whether normalization ran before the comparison.
- **NFKD compatibility forms (unicode)** — NFKD collapses fullwidth, ligature, and compatibility forms into plain ASCII, so canonically distinct inputs normalize to identical outputs.
- **Mixed line separators (string)** — Five line separators (CR, LF, CRLF, U+2028, U+2029) split text into inconsistent line counts depending on which splitter the port actually uses.
- **Embedded NUL bytes (string)** — Embedded NUL characters terminate C strings, truncate some parsers, and print as nothing in logs, so truncation bugs reproduce only for these inputs.
- **C0/C1 control characters (string)** — Raw C0/C1 control bytes are stripped or reinterpreted by terminals, XML parsers, and JSON sanitizers, so round-tripping through any of them changes the value.
- **Turkish i permutations (unicode)** — The four i and I letter forms fold into each other differently per locale, so case-insensitive comparison built on toLowerCase yields both false matches and false misses.
- **Greek final sigma mix (unicode)** — Final sigma and regular sigma are distinct code points that case-fold into each other contextually, so Greek conversion and equality fail without special-casing word ends.
- **Fullwidth alphanumerics (unicode)** — Fullwidth digits and letters look like their ASCII twins but are different code points, so numeric parsing, sorting, and matching silently miss them.
- **Ligature characters in words (unicode)** — Ligature characters render as two letters but count as one code unit, so search, replace, and length logic that expects the expanded letters fails.
- **Mathematical alphanumerics (unicode)** — Mathematical alphanumerics are astral code points that NFKD-normalize back to plain letters, so length, indexing, and normalization disagree with the visible text.
- **Multi-char case folding (unicode)** — These characters case-map to multi-character results, so single-character toUpperCase or toLowerCase rewrites produce strings longer or shorter than predicted.
- **JSON with raw U+2028/U+2029 (string)** — JSON.stringify leaves raw U+2028 and U+2029 unescaped, which is valid JSON but breaks eval-style consumers and pre-ES2019 JavaScript literals.
- **XML entity soup (string)** — Half-decoded entity text mixes literal markup with escape sequences, so both double-escaping and double-decoding corrupt the value on the next pass.
- **Partially percent-encoded URLs (string)** — Partially percent-encoded strings make decodeURIComponent throw on stray percent signs while decodeURI passes them through, so validation paths diverge.
- **Percent-padded strings (string)** — Percent-heavy strings collide with format-string engines, so printf-style interpolation consumes or chokes on the stray specifiers.
- **Negative zero (number)** — Negative zero equals positive zero but stringifies and signs differently, so sign-preserving arithmetic and serialization round-trips flip it.
- **NaN and finite neighbors (number)** — NaN is unequal to itself, so equality-based dedup, sorting, and Map or Set keys treat one NaN as many distinct values.
- **Infinities and overflow boundary (number)** — Infinities serialize as null under JSON, poison arithmetic that expected finite bounds, and sit one multiplication away from the finite maximum.
- **Safe integer edges (number)** — Integers past 2^53 lose units in the last place, so +1 and +2 collapse toward the same double and bit-exact round-trips through Number fail.
- **Decimal float sums (number)** — Binary floating point makes simple decimal sums land on values like 0.30000000000000004, so equality against the decimal expectation fails.
- **Exponent notation switch points (number)** — String(number) switches notation at 1e-7 and 1e21, so digit-counting and parsing logic sees two different textual shapes for adjacent values.
- **Denormal doubles (number)** — Denormals flush to zero under multiplication and slip past integer-based epsilon checks, so tiny-value preservation silently fails.
- **Overflow to Infinity (number)** — Products of large finite doubles overflow to Infinity, so code that checks isFinite before multiplying still ends up with infinities after.
- **Weird parseInt strings (number)** — parseInt and Number disagree on hex prefixes, leading whitespace, and trailing garbage, so one string parses differently per parser.
- **Weird parseFloat strings (number)** — Malformed numeric strings parse partially or to Infinity instead of NaN under parseFloat, so validation through Number versus parseFloat diverges.
- **toFixed rounding traps (number)** — toFixed rounds through the binary representation, so values like 2.675 round down where decimal arithmetic would round up.
- **Hex/octal/binary literal forms (number)** — Numeric literal syntax with prefixes and underscore separators parses in source code but returns NaN through Number(), so lookalike strings and numbers mismatch.
- **Huge bigints (bigint)** — Bigints beyond 64 bits have no Number or JSON representation, so any coercion to double loses the high bits silently.
- **Negative bigint Int64 edges (bigint)** — Negative bigints crossing the signed 64-bit boundary alias Int64 edges, so narrowing conversions wrap, throw, or clamp depending on the path.
- **DST transition instants (date)** — Clock time repeats or skips an hour across DST transitions, so hour arithmetic on local times double-counts or loses an hour near the boundary.
- **Epoch millisecond boundaries (date)** — The maximum representable date is one millisecond short of the next tick, so boundary+1 becomes an Invalid Date whose methods all return NaN.
- **Year 9999 ceiling (date)** — The year 9999 ceiling collides with sentinel values like 9999-12-31 used by SQL and parsers, so clamping and comparison logic misclassifies it.
- **Leap-day dates (date)** — Feb 29 silently rolls into March 1 in non-leap century years like 1900, so leap-year checks and date round-trips disagree.
- **Feb 29 in non-leap years (date)** — A Feb 29 component object in a non-leap year is valid data but unconstructable as a Date, so validation that only checks ranges accepts it.
- **ISO with exotic offsets (date)** — Extreme and fractional UTC offsets like +05:45 and +14:00 parse differently across ISO parsers, so timestamps shift by whole hours between layers.
- **Pre-epoch dates (date)** — Negative milliseconds and years 0-99 hit the two-digit year remapping rule, so constructing from small year numbers yields 19xx dates instead.
- **Far-future and invalid dates (date)** — Dates near the 275760 ceiling and Invalid Dates both stringify deceptively, so parsers that fall back to the current time hide the failure.
- **Arrays with holes (array)** — Holes compare equal to undefined but are distinct to for-in loops, hasOwnProperty, and JSON serialization, so iteration styles disagree on the same array.
- **Frozen object with thawed nested (object)** — Writes to a frozen object throw only in strict mode and fail silently otherwise, while the unfrozen nested object still mutates underneath.
- **Throwing getter property (object)** — Reading an enumerable property throws, so serializers, loggers, and deep-equality walkers that touch every key crash mid-traversal.
- **Symbol-keyed object (object)** — Symbol keys are skipped by JSON.stringify and Object.keys but visible to Reflect.ownKeys, so serialization and enumeration see different objects.
- **Deeply nested object (object)** — Deeply nested objects overflow recursive walkers and JSON.stringify stack limits, so serialization crashes at a depth-dependent point.
- **Wide key-count object (object)** — Hundreds of keys stress key-ordering assumptions and canonicalization, so sorted-key canonical JSON and insertion-order maps disagree.
- **Self-referencing structures (object)** — Self-referencing structures make JSON.stringify throw and naive deep-clone loop forever, so serialization must detect cycles it usually never sees.
- **Null-prototype object (object)** — A null-prototype object has no toString, valueOf, or hasOwnProperty, so String coercion, concatenation, and inherited-method calls throw.
- **Mixed-kind array (array)** — An array of every primitive kind plus a function defeats type-narrowed ports and sorting, since comparators must handle incomparable pairs.
- **Long integer array (array)** — Tens of thousands of elements expose off-by-one and quadratic behavior, so length assumptions and per-element costs blow past limits.
- **Regex backreference sources (regex)** — Backreference sources that reference missing groups throw at RegExp construction, and ones that can match empty strings send backtracking engines looping.
- **Catastrophic regex sources (regex)** — Nested quantifier shapes are catastrophic backtracking bait, so compiling and running these sources hangs naive engines.
- **Unicode property escapes (regex)** — Unicode property escapes require the u flag and newer engines, so the same source compiles in one parser and throws in another.
- **Arguments-shaped plain object (misc)** — It quacks like legacy arguments but lacks callee and iterator behavior, so ports special-casing arguments misroute it while a mismatched length defeats count checks.
- **Quoted CSV lines (misc)** — Quoted CSV fields hide commas, doubled quotes, and embedded newlines, so naive split-by-comma parsing sees a different number of columns.
- **Markdown/HTML injection strings (misc)** — Markdown and HTML metacharacters survive escaping layers and re-render as links, tables, or script tags in generated docs.

## gate (40)

- **port.ts transpiles [error]** — The port must transpile to CommonJS JavaScript with the project-local TypeScript.
- **port.ts typechecks [warn]** — port.ts is typechecked with the project-local tsc; ports may type loosely, so this is advisory.
- **manifest API fully exported [error]** — Every function named in the manifest must be exported as a function by the compiled port.
- **minimum recorded cases [error]** — A port is only provable against a minimum volume of recorded behavior.
- **every function has a proven case [error]** — A manifest function with zero successful recordings is unprovable and fails the gate.
- **recorded behavior matches [error]** — Every recorded case must replay identically through the port (no failures, no missing, no stale knowns).
- **known-diff ledger is clean [error]** — Known-diff ledger entries that no longer excuse any observed diff must be pruned.
- **diff progress is not stalled [error]** — Three diff attempts with no improvement means the porting approach is stuck.
- **recording fingerprint is fresh [error]** — The original sources must not have changed since the recording was made.
- **no unfinished-work markers [error]** — TODO / FIXME / HACK / XXX markers mean the port is not finished.
- **no eval / Function constructor [error]** — eval and the Function constructor defeat replay and every static check in the toolchain.
- **no console output [error]** — Ports must be pure functions; console output belongs to the application, not the port.
- **no process.exit [error]** — A port must never terminate the host process.
- **no filesystem IO [error]** — Ports are pure functions; filesystem IO (sync or via require) belongs to the application.
- **no dynamic require [error]** — require() must only receive string literals so the port stays statically analyzable.
- **no denied module imports [error]** — port.ts must not import IO or network modules from the deny list.
- **camelCase function names [warn]** — Manifest function names should match camelCase so the ported API matches JS conventions.
- **no exports beyond the manifest [warn]** — The port should not export functions that the manifest does not declare.
- **port LOC within budget [error]** — Port LOC must stay within a growth factor of the original plus a small allowance.
- **cyclomatic complexity within limit [warn]** — No function in port.ts may exceed the configured cyclomatic complexity limit.
- **function length within limit [warn]** — No function body in port.ts may exceed the configured line span.
- **nesting depth within limit [warn]** — No function body in port.ts may nest deeper than the configured limit.
- **parameter count within limit [warn]** — No function in port.ts may take more parameters than the configured limit.
- **any usage within limit [warn]** — Explicit any annotations in port.ts must stay under the configured limit.
- **benchmark timings exist [warn]** — A port should carry benchmark timings before it is trusted with production traffic.
- **benchmark shows no regression [warn]** — The port's geomean speedup against the original must clear the configured floor.
- **deterministic replay (no clock/random) [error]** — Ports must replay recorded inputs deterministically: no clock reads, no random sources.
- **no embedded secrets [error]** — Known credential shapes (AWS keys, GitHub tokens, private keys, Stripe live keys) must not be embedded.
- **no prototype pollution [error]** — port.ts must not assign to __proto__ or Object.prototype members.
- **license file present [warn]** — The workspace should carry a LICENSE (or LICENSE.md / LICENSE.txt) file.
- **README present [warn]** — README.md must exist and carry more than a stub (over 200 bytes).
- **CHANGELOG present [warn]** — CHANGELOG.md must exist so swaps and reversions are traceable.
- **package.json well-formed [warn]** — package.json must parse and declare name, version and license.
- **engines.node covers runtime [warn]** — package.json should declare engines.node, and the current node major must satisfy its lower bound.
- **zero runtime dependencies [warn]** — The tool ships zero runtime deps; a workspace that declares dependencies gets an advisory warning.
- **dependencies within allowlist [warn]** — Any declared dependency must appear in the configured allowlist (empty by default: deny all extras).
- **marker round-trip verified [error]** — When a port is enabled, its marker round-trip hash must verify (not applicable otherwise).
- **kill-switch guard present [error]** — When a port is enabled, the original module must contain the kill-switch check (not applicable otherwise).
- **transpile output reproducible [warn]** — Two consecutive transpiles of port.ts must emit byte-identical port.compiled.js.
- **evidence records complete [warn]** — The port dir needs enough evidence.jsonl records and no unresolved unknowns.jsonl entries.

## doctor (26)

- **Node version** — Node >= 18 is required; 16/17 warn, older fails.
- **Node type stripping** — Native type stripping (process.features.typescript) lets .ts run directly.
- **Writable cwd** — The working directory must be writable (ports, cases and state live there).
- **Disk space** — At least 100 MB free is needed; 20-100 MB warns, below 20 MB fails.
- **TypeScript compiler** — A local typescript package or tsc on PATH is needed to transpile ports.
- **git on PATH** — git is optional; marker-block edits still work without it.
- **tar on PATH** — tar is optional; it powers the package step.
- **Ports root** — .tsa/ports holds one directory per port (meta, cases, port.ts).
- **Port metadata** — Every port directory carries a meta.json with id and a functions array.
- **Recorded cases** — Every port has a non-empty cases.jsonl recorded from real calls.
- **Orphan port dirs** — Port directories without meta.json are leftovers to delete or re-bridge.
- **config.json** — .tsa/config.json, when present, must parse as a JSON object.
- **state.json** — .tsa/state.json, when present, must parse as a JSON object.
- **Port compiles** — The first port's port.ts must transpile with the TypeScript compiler.
- **Marker integrity** — Every enabled port keeps its marker block in the original module.
- **Kill switch** — TSA_DISABLE=1 falls back to originals; enabled shims must guard on it.
- **Audit chain** — .tsa/audit.jsonl rows are hash-chained; a break means tampering.
- **Evidence ledger** — Evidence rows need id, confidence, statement and authority.
- **Features manifest** — FEATURES.md must claim the machine-counted feature total (>= 500).
- **License** — A LICENSE file at the repo root.
- **README** — A README.md with real content (> 500 bytes).
- **Changelog** — A CHANGELOG.md records verified releases.
- **package.json** — package.json parses and carries name and version strings.
- **Lockfile** — A lockfile pins the dependency tree.
- **Dist build** — dist/main.js is the built CLI entry.
- **doctor rides the audit-chain verify**

## codec (25)

- **$undefined codec**
- **$num codec (NaN / ±Infinity / -0)**
- **$bigint codec**
- **$utf16 lone-surrogate codec**
- **$map codec**
- **$set codec**
- **$date codec (invalid dates too)**
- **$regexp codec**
- **$error codec (name, message, normalized stack, cause)**
- **$buffer codec (Node Buffer)**
- **$typed codec (every TypedArray kind)**
- **$bytes codec (Uint8Array)**
- **$ab codec (ArrayBuffer / SharedArrayBuffer)**
- **$dv codec (DataView)**
- **$url codec (WHATWG URL)**
- **$urlq codec**
- **$args codec (legacy arguments object)**
- **$ctor codec (class instance shape)**
- **$symbol codec (description)**
- **$function codec (name + FNV fingerprint)**
- **$cycle codec (self-referential structures)**
- **$weak codec (WeakMap/WeakSet skip note)**
- **$trunc codec (depth/breadth guards)**
- **$getter codec (throwing getters recorded, not triggered twice)**
- **$object marker-collision escape**

## util (20)

- **FNV-1a 32-bit fingerprints**
- **SHA-256 hashing (node:crypto)**
- **canonical JSON (sorted keys)**
- **quantile/median**
- **variance/stdev/cv/mad**
- **IQR outlier counting**
- **Welch t-test with small-df tables**
- **Mann-Whitney U with tie correction**
- **erf-based normal CDF**
- **histogram bucketing**
- **ASCII sparkline**
- **ASCII progress bars**
- **column table renderer**
- **longest-common-subsequence**
- **atomic JSON writes**
- **path traversal guard (safeUnder)**
- **filtered directory walker**
- **fmtBytes/fmtPct/fmtX/fmtMs formatters**
- **precise value kind naming**
- **groupBy/uniqueBy**

## diff (16)

- **byte-level canonical JSON comparison**
- **key-order-significant vs --ignore-key-order**
- **float-only relative tolerance (near)**
- **NaN equality under tolerance**
- **both-threw = pass (exception equivalence)**
- **known-diffs ledger with REQUIRED reasons**
- **stale known-diffs detection**
- **anti-flake re-run option**
- **anti-stall: 3 no-improvement attempts flagged**
- **mismatch display cap (20)**
- **stack normalization (paths and addresses stripped)**
- **--actual: verify ANY language's port**
- **per-case 10s timeout**
- **diff-history.jsonl trend tracking**
- **per-function ok-case accounting**
- **missing-export detection**

## bench (15)

- **geometric-mean speedup**
- **per-function speedup table**
- **p50/p90/p99 per side**
- **coefficient of variation**
- **1.5*IQR outlier counts**
- **Welch t-test (samples-based significance)**
- **Mann-Whitney U rank test**
- **regression verdict vs floor**
- **adaptive pass count within a time budget**
- **per-iteration sample files both sides**
- **speedscope profile export**
- **chrome trace export**
- **original side adoptable from foreign recorder**
- **bench history jsonl**
- **configurable significance alpha**

## analyzer (15)

- **full TS/JS lexer (strings/templates/regex/numbers)**
- **division-vs-regex disambiguation**
- **template literal + interpolation tracking**
- **function extraction (decl/arrow/method)**
- **async/generator flags**
- **cyclomatic complexity per function**
- **max nesting depth**
- **parameter counting**
- **function length metrics**
- **cross-file fan-in heuristic**
- **static hotspot score**
- **V8 --cpu-prof ingestion**
- **outermost-loop (covered_by) heuristic**
- **ESM + CJS export detection**
- **configurable directory skipping**

## renderer (14)

- **Terminal renderer (.txt)**
- **Plain text renderer (.txt)**
- **JSON renderer (.json)**
- **JSON lines renderer (.jsonl)**
- **Markdown renderer (.md)**
- **HTML renderer (.html)**
- **SARIF 2.1.0 renderer (.sarif)**
- **JUnit XML renderer (.xml)**
- **CSV renderer (.csv)**
- **Mermaid renderer (.mmd)**
- **GraphViz renderer (.dot)**
- **Speedscope renderer (.speedscope.json)**
- **Chrome trace renderer (.trace.json)**
- **term/text shared rendering core**

## ops (14)

- **tar.gz packaging via system tar**
- **sha256 + byte manifest verification**
- **package verify command**
- **bash/zsh/fish completion scripts**
- **roff manual page generator**
- **generated-artifact cleanup**
- **MCP stdio server (JSON-RPC 2.0)**
- **initialize/tools-list/tools-call protocol**
- **Claude plugin manifest**
- **Claude skill (SKILL.md) with loop instructions**
- **commands/tsa.md agent doc**
- **index.ts library API**
- **port .gitignore scaffold**
- **TASK.md agent handoff generation**

## switch (12)

- **TSA_DISABLE=1 global kill switch**
- **TSA_UNIT_<ID>=1 per-unit kill switch**
- **percentage rollout (deterministic id+pid hash)**
- **fast-anything style marker blocks**
- **byte-for-byte restore with sha256 proof**
- **CRLF-aware marker splicing**
- **post-enable verify sentry**
- **auto-disable on failing verify**
- **require() failure falls back to original**
- **enable refuses unverified ports**
- **switches board command**
- **per-unit state with fail streaks**

## evidence (11)

- **evidence records with id/statement/authority**
- **confidence grades: observed/derived/inferred**
- **evidence locations (files that back a claim)**
- **explicit limitations per record**
- **unknowns ledger (open questions)**
- **unknowns resolution flow**
- **evidence schema verification**
- **evidence-complete gate rule**
- **evidence actions in the audit chain**
- **evidence schema doctor check**
- **sha-derived evidence/unknowns ids**

## testing (11)

- **built-in zero-dep test runner**
- **describe/it blocks with timeouts**
- **assertion helpers (eq/deep/throws/near)**
- **TAP output mode**
- **quiet mode (summary only)**
- **non-zero exit on failure**
- **-t name filter**
- **selftest covers codec/diff/lexer/markers/e2e**
- **asserts feature count >= 500**
- **selftest discovers dist/test/*.test.js**
- **pass/fail summary + duration**

## security (10)

- **secrets scan gate (AKIA/ghp_/keys)**
- **eval/Function ban in ports**
- **prototype-pollution ban**
- **denied module imports for ports**
- **spawns always time-bounded**
- **atomic state writes (tmp+rename)**
- **works fully offline**
- **sha256 manifest for packaged artifacts**
- **tamper-evident hash-chained audit log**
- **deterministic replay (Math.random/Date pinned)**

## record (9)

- **type probing (one-value-at-a-time)**
- **85% well-typed shaped generation**
- **curated semantic trap pools**
- **arity-matched inputs**
- **cases.jsonl lossless recording**
- **recorded-from.json source fingerprint**
- **stale recording detection**
- **per-case timeout + async support**
- **records its own examples**

## app (8)

- **front-door module generator**
- **unit wiring map**
- **lift fallback with failure accounting**
- **whole-app capture harness**
- **whole-app replay harness**
- **shadow proxy capture (live traffic)**
- **stdout effects captured during replay**
- **front-door env routing per unit**

## pipeline (8)

- **one-shot full pipeline (go)**
- **stage timing table**
- **stop-on config (diff|gate|never)**
- **pre/post stage hooks in config**
- **watch mode with debounce**
- **artifact map per stage**
- **unit fail streaks across runs**
- **lifecycle counters in state**

## driver (7)

- **CJS->ESM dynamic import bridge for originals**
- **per-case timeout via promise race**
- **async original support (thenables awaited)**
- **per-function input grouping**
- **encoded args in, encoded results out**
- **original micro-benchmarking (20 cases)**
- **per-iteration sample capture**

## agent-loop (7)

- **TASK.md behavior contract section**
- **TASK.md sample-call table**
- **TASK.md undo instructions**
- **port .gitignore scaffold**
- **typed port.ts stubs with TODO gates**
- **meta.json port manifest**
- **module introspection for --functions**

## ux (6)

- **table renderer with headers**
- **NO_COLOR-aware colors**
- **ASCII bar + histogram renderers**
- **bounded output everywhere**
- **status table with verify/canary columns**
- **distinct exit codes (1 gate fail, 2 usage)**

## mcp (4)

- **MCP notifications + ping handled**
- **MCP structuredContent + text content**
- **MCP isError propagation**
- **29 MCP tools with JSON schemas (registry-counted)**

## build (3)

- **port transpile (typescript package)**
- **full tsc --noEmit typecheck**
- **native node TS stripping detection**

## report (3)

- **single ReportDoc for all renderers**
- **audit tail in reports**
- **feature count embedded in reports**

## state (3)

- **append-only audit jsonl**
- **sha256 hash chain with verify**
- **atomic state writes**

## marker (3)

- **marker strip loop guard (100 blocks)**
- **sha256 before/after restore proof**
- **per-unit env switch name derivation**

## analyze (3)

- **analyze directory walker with skip list**
- **non-comment LOC counting**
- **ESM + CJS export pattern detection**

## cases (1)

- **fnv-based case identity dedupe**

## mcp (29)

- 24 MCP tools served over stdio by `tsa mcp` (see `tsa mcp` tools/list)
