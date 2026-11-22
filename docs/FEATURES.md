# Feature catalog

typescript-anything counts its own features from the live registry, not vibes: **1725 machine-counted features** across **425 modules** in 12 categories. Regenerate with `npm run features-doc` / verify with `ta features count`.

## codecs (25 modules, 100 features)

### `codec-abort-signal`

Abort Signal Codec — Records AbortSignal state losslessly — the aborted flag plus the reason value encoded recursively — and revives aborted signals through the static AbortSignal.abort factory.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-abort-signal:aborted-state` | codec | The aborted flag is captured exactly; pending signals record aborted:false and never fake a cancelled state. |
| `codec-abort-signal:reason-nested` | codec | Arbitrary reason values (DOMException, Error, string, object) are encoded recursively through the nested encodeValue callback. |
| `codec-abort-signal:static-revive` | codec | Aborted signals revive via the static AbortSignal.abort(reason) factory when available, with a controller.abort(reason) fallback for older runtimes. |
| `codec-abort-signal:pending-stub` | codec | Non-aborted signals decode as fresh pending stub signals; an armed future abort cannot be recreated from JSON, and the encoding states that explicitly. |

### `codec-arguments-object`

Arguments Object Codec — Records legacy `arguments` objects (length, indexed elements, sloppy-mode callee) and revives them as plain array-like objects that stay spreadable after replay.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-arguments-object:arguments-shape` | codec | Detects values carrying the [object Arguments] toString tag and records the length plus every indexed element. |
| `codec-arguments-object:indexed-revive` | codec | Decoded values are plain objects with String(index) keys 0..n-1 mirroring the original arguments indexing. |
| `codec-arguments-object:length-capture` | codec | The non-enumerable own `length` property is captured explicitly because plain key scans miss it. |
| `codec-arguments-object:spreadable-convert` | codec | Revived arguments get a non-enumerable @@iterator generator so spread ([...args]) and for..of keep working after replay. |

### `codec-arraybuffer`

ArrayBuffer Codec — Records ArrayBuffer and DataView contents with byte offsets and resizability, detects detached views, and refuses to snapshot SharedArrayBuffer memory.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-arraybuffer:buffer-roundtrip` | codec | Live ArrayBuffer contents survive as byte arrays with byteLength, resizability, and maxByteLength capacity intact. |
| `codec-arraybuffer:dataview-offsets` | codec | DataViews are re-positioned at their original byteOffset inside a reconstructed host buffer so offset reads match after replay. |
| `codec-arraybuffer:detached-detection` | codec | A DataView whose byteLength getter throws (or an underlying zero-capacity buffer) is recorded as detached instead of crashing the recorder. |
| `codec-arraybuffer:shared-refusal` | codec | SharedArrayBuffer is intentionally not snapshotted; it is recorded as an opaque refusal marker with its byteLength only. |

### `codec-blob-like`

Blob-like Codec — Records Blob and File metadata (size, MIME type, name, lastModified) synchronously; the byte payload needs async APIs, so it is marked opaque rather than guessed.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-blob-like:blob-metadata` | codec | Blob size and MIME type are captured from the sync properties; the payload is marked opaque because arrayBuffer()/text() are async. |
| `codec-blob-like:file-fields` | codec | File instances additionally record name and lastModified so revived File objects keep their identity fields. |
| `codec-blob-like:size-capture` | codec | The reported byte size is recorded exactly, giving diffs a stable observable even when bytes themselves are opaque. |
| `codec-blob-like:type-preserve` | codec | The Blob.type string (including empty and exotic MIME values) round-trips into the revived Blob or File constructor options. |

### `codec-class-private`

Class Private Fields Codec — Records class instances that declare #private elements: constructor name, private element names parsed from the class source, public own properties, and static properties.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-class-private:class-metadata` | codec | Constructor name, prototype tags (three hops), and private element presence are recorded alongside the public own-property payload. |
| `codec-class-private:private-count` | codec | Private #names are invisible to reflection, so they are recovered best-effort from the constructor source (quotes/comments stripped) and the count is recorded. |
| `codec-class-private:static-props` | codec | Own static properties of the constructor are read defensively (throwing getters recorded instead of crashing) and encoded with the instance. |
| `codec-class-private:ctor-name` | codec | The instance constructor name (including anonymous-class fallbacks) is captured so diffs can label class instances by their class. |

### `codec-collections-nested`

Nested Collections Codec — Encodes Maps and Sets that contain other collections or non-primitive keys, proving the nested encodeValue callback round-trips arbitrarily deep collection structures.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-collections-nested:nested-collections` | codec | Map-in-Map, Set-in-Map, and Map-in-Set structures recurse through the encodeValue callback so every level is recorded losslessly. |
| `codec-collections-nested:object-keys-map` | codec | Maps keyed by objects, arrays, or functions encode the key itself with encodeValue, keeping key identity in the recorded form. |
| `codec-collections-nested:mixed-entries` | codec | Entries mixing primitives, objects, and collections in both key and value positions are recorded as explicit [key, value] pairs. |
| `codec-collections-nested:depth-limits` | codec | Entry width is capped with an explicit truncated marker, and depth is delegated to the serializer budgets that flow through encodeValue. |

### `codec-date-exotic`

Exotic Date Codec — Records Date values by exact millisecond timestamp, including invalid dates, negative years, negative epochs, and both ends of the ECMAScript date range.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-date-exotic:invalid-dates` | codec | NaN-time dates encode as { iso: "invalid" } and revive as new Date(NaN) so Invalid Date survives replay verbatim. |
| `codec-date-exotic:year-boundaries` | codec | Both range endpoints (year 275760 and year -271821) are flagged with atMax/atMin markers while toISOString extended-year forms are kept for human diffs. |
| `codec-date-exotic:epoch-negatives` | codec | Pre-1970 timestamps (negative getTime values, BCE years) round-trip through the raw time value rather than a lossy ISO string. |
| `codec-date-exotic:ms-precision` | codec | The exact integer millisecond count is captured via getTime(), preserving sub-second precision that short ISO forms would drop. |

### `codec-detached-buffer`

Detached Buffer Codec — Detects ArrayBuffers whose bytes are gone (detached by transfer, or observationally identical zero-capacity buffers) and revives them as fresh empty buffers.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-detached-buffer:detach-detect` | codec | byteLength 0 combined with a collapsed maxByteLength capacity flags a buffer as detached; live resizable buffers shrunk to 0 keep their capacity and stay out of this codec. |
| `codec-detached-buffer:transfer-after` | codec | Buffers detached by structuredClone transfer or postMessage are caught after the fact through the byteLength/maxByteLength probe, since no detached flag exists in the language. |
| `codec-detached-buffer:empty-revive` | codec | Decoding always returns a freshly allocated zero-byte ArrayBuffer, which is behaviourally identical to the recorded (unusable) buffer. |
| `codec-detached-buffer:transferable-guard` | codec | Encoding never performs transfer-based probing, so recording can never detach the source, and the revived buffer is a plain (non-shared) ArrayBuffer that stays transferable downstream. |

### `codec-error-cause`

Error Cause Codec — Records Errors with nested cause chains, AggregateError payloads, subclass names, and extra own properties; non-Error thrown values ride along inside the cause chain.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-error-cause:cause-chains` | codec | err.cause is encoded recursively, so arbitrary nesting (Error→Error→string) survives as a chain of codec markers, one level per link. |
| `codec-error-cause:aggregate-errors` | codec | AggregateError.errors arrays are captured element-by-element so failed-parallelism shapes (Promise.allSettled-style) replay intact. |
| `codec-error-cause:subclass-names` | codec | Standard subclass names (TypeError, RangeError, …) revive as the real builtin class; custom subclass names are restored as the name property. |
| `codec-error-cause:nonerror-throw` | codec | Causes that are strings, plain objects, or numbers (classic non-Error throw sites) are preserved as first-class encoded values, not coerced to messages. |

### `codec-finalization`

Finalization Codec — Records FinalizationRegistry state honestly — presence plus a live sentinel probe — and revives a fresh instrumented registry that logs the held values and unregister tokens it observes after finalization runs.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-finalization:registry-presence` | codec | FinalizationRegistry instances encode as opaque presence markers — registered targets are weakly held and not enumerable, and the encoding says so outright. |
| `codec-finalization:sentinel-probe` | codec | Encode performs a register → unregister round-trip with a sentinel target, held value and token; the dirty flag records the transient state and always ends false (unregistered immediately). |
| `codec-finalization:held-capture` | codec | The revived registry records every (held value, unregister token) pair: the cleanup callback appends {held} and the instrumented unregister wrapper appends the token, both with timestamps. |
| `codec-finalization:decode-stub` | codec | Decode always returns a fresh live FinalizationRegistry (original identity is not serializable); when the global is missing it degrades to an opaque marker. |

### `codec-fn-metadata`

Function Metadata Codec — Records every function flavour — arrows, classes, async, generators, bound functions — with name, arity, and kind flags, reviving type-faithful stubs.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-fn-metadata:async-generator-detect` | codec | Constructor identity (AsyncFunction, GeneratorFunction, AsyncGeneratorFunction) distinguishes async, generator, and async-generator functions. |
| `codec-fn-metadata:arrow-detect` | codec | Arrow functions are identified by their missing `prototype` property and revived as real arrow stubs, not function(){} stand-ins. |
| `codec-fn-metadata:bound-marking` | codec | Bound functions (name starting with "bound ") are marked, and their remaining arity (original length minus bound arguments) is captured. |
| `codec-fn-metadata:arity-capture` | codec | The declared length (pre-rest-parameter count, per ECMAScript length semantics) is recorded and re-defined on the revived stub. |

### `codec-intl-locale`

Intl.Locale Codec — Records Intl.Locale tags with their language/script/region subtags and unicode extension keys (calendar, hourCycle, numeric, caseFirst), reviving via the canonical tag.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-intl-locale:locale-roundtrip` | codec | new Intl.Locale(tag) reconstruction from the recorded canonical toString() keeps language, script, and region subtag-cased correctly. |
| `codec-intl-locale:unicode-ext` | codec | Extension subtags (u-ca-…, u-hc-…, u-kn) survive through the recorded tag string and are also broken out as explicit fields for diff visibility. |
| `codec-intl-locale:calendar-hourcycle` | codec | calendar and hourCycle values are captured as standalone fields so order-insensitive diffs can compare them without re-parsing the tag. |
| `codec-intl-locale:casefold-fallback` | codec | If a recorded tag fails to parse (hand-edited data), decoding retries with a lowercased tag before giving up to an opaque marker. |

### `codec-intl-segments`

Intl Segments Codec — Records Intl.Segmenter results losslessly — Segmenter instances, Segments sequences, and SegmentData items — with the joined string as a drift check and granularity recovered by exact re-segmentation matching on decode.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-intl-segments:segment-list` | codec | The full bounded (segment, index) sequence is captured with count and truncation flag; Segmenter instances record locale and resolved granularity from resolvedOptions(). |
| `codec-intl-segments:grapheme-join` | codec | The joined string (concatenation of all segments) is recorded beside input, so dropped or reordered grapheme clusters break the visible join === input invariant. |
| `codec-intl-segments:granularity-recover` | codec | Granularity is not exposed by Segments/SegmentData in Node; decode re-segments the input with grapheme/word/sentence candidates and accepts only an exact boundary match. |
| `codec-intl-segments:live-resegment` | codec | Decode revives a live Segments object (and the exact SegmentData item by index) by re-running Intl.Segmenter; unmatched shapes fall back to a plain replay record with an explicit note. |

### `codec-iterator-helpers`

Iterator Helper Codec — Records iterator-helper chains (map/filter/take/drop/flatMap over any iterator) as a bounded window of next() steps — value + done per step — and revives the sequence as a fresh iterator on decode.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-iterator-helpers:step-value` | codec | Each recorded step carries its value encoded recursively via encodeValue, so objects, typed arrays and nested values inside the chain stay lossless. |
| `codec-iterator-helpers:done-sequence` | codec | Per-step done flags are preserved exactly, including the terminal {done:true} step, plus a stoppedBy marker (done \| window \| error) for truncated chains. |
| `codec-iterator-helpers:next-replay` | codec | Decode revives a fresh sync iterator whose next() replays the recorded window in order and finishes done:true, matching the recorded iteration shape. |
| `codec-iterator-helpers:nested-flatten` | codec | Step values that are themselves iterator helpers are encoded recursively through encodeValue, flattening flatMap chains into nested {$codec} rows instead of opaque blobs. |

### `codec-map-key-order`

Map Key Order Codec — Makes Map insertion order a first-class recorded field (keyOrder plus a fingerprint) so order-insensitive comparisons can still detect ordering drift between record and replay.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-map-key-order:key-order-capture` | codec | Insertion order is recorded as an explicit keyOrder array alongside the entries, independent of how entries happen to be laid out. |
| `codec-map-key-order:order-fingerprint` | codec | An FNV-1a hash over the ordered key list gives diffs a single stable scalar to compare even when the whole ignoreKeyOrder profile is active. |
| `codec-map-key-order:empty-map` | codec | Zero-entry Maps encode as { size: 0, keyOrder: [] } and revive as truly empty Maps, distinguishing them from missing values. |
| `codec-map-key-order:single-key-fast-path` | codec | One-entry Maps use a compact single-entry form without the duplicated keyOrder field, since a singleton has only one possible order. |

### `codec-property-attrs`

Property Descriptor Codec — Records full property-descriptor metadata (enumerable/writable/configurable flags, accessors, symbol keys, frozen state) for objects where a plain value scan would lose shape information.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-property-attrs:descriptor-flags` | codec | enumerable/writable/configurable are recorded per own property and re-applied with defineProperty on revival. |
| `codec-property-attrs:accessor-marking` | codec | Getter/setter properties are marked as accessors and their functions encoded as metadata — getters are never invoked during recording. |
| `codec-property-attrs:symbol-keys` | codec | Object.getOwnPropertySymbols keys are captured (the symbol itself goes through the nested symbol codec) and re-installed as symbol-keyed properties. |
| `codec-property-attrs:frozen-detect` | codec | Frozen/sealed/non-extensible states are recorded and re-applied (freeze/seal) so tamper-proof objects replay with the same integrity level. |

### `codec-prototype-tags`

Prototype Tag Codec — Walks the prototype chain of custom-prototype objects up to three hops, records constructor names as tags, and revives a plain object carrying those tags.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-prototype-tags:proto-tags` | codec | Constructor names along the chain (e.g. Foo → Object) are recorded so diffs can see class lineage even though identity is not restorable. |
| `codec-prototype-tags:three-hops` | codec | The walk is capped at three getPrototypeOf hops; deeper chains record a truncatedChain marker instead of looping or throwing. |
| `codec-prototype-tags:builtin-chain` | codec | Builtin terminal nodes (Object, Array-style prototypes, null) are recorded as ordinary tags whenever the walk reaches them, keeping builtin lineage visible. |
| `codec-prototype-tags:revive-plain` | codec | Decoding yields a plain object with the recorded own properties plus a non-enumerable $protoTags list — honestly documented as shape-only restoration. |

### `codec-readable-chunks`

Stream Chunk Codec — Records Node stream.Readable chunk sequences losslessly: a bounded window of synchronously drained chunks, the eof flag, and the backpressure state, replayed as a fresh iterable on decode.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-readable-chunks:chunk-window` | codec | Pauses the stream and drains up to 128 buffered chunks through read(); every chunk is encoded recursively via encodeValue, with a truncated flag when the window fills. |
| `codec-readable-chunks:eof-flag` | codec | readableEnded / readable state is recorded as eof, distinguishing fully-ended streams from still-readable ones whose window only sampled the buffer. |
| `codec-readable-chunks:backpressure-flag` | codec | isPaused(), readableFlowing and the pre-drain readableLength are captured; backpressure is derived as paused-or-not-flowing and recorded as a boolean. |
| `codec-readable-chunks:decode-iterator` | codec | Decode returns a fresh object that is both a sync iterator and an async iterable, yielding the decoded chunks in order and finishing done:true at eof. |

### `codec-regexp-flags`

RegExp Flags Codec — Records RegExp source and flags verbatim plus sticky lastIndex, property-escape hints, and unicode-mode (u/v) classification, reconstructing with exact flag sets.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-regexp-flags:flag-roundtrip` | codec | The flags string (d g i m s u v y in canonical order) is captured and re-applied verbatim, so exotic combinations like /gv reconstruct exactly. |
| `codec-regexp-flags:sticky-lastindex` | codec | lastIndex is captured and restored, which matters for sticky (/y) and global (/g) regexes whose exec/test positions mutate across calls. |
| `codec-regexp-flags:property-escapes` | codec | Sources like \p{Script=Greek} are preserved byte-exact through the source property (never via toString re-parsing) and flagged for diff visibility. |
| `codec-regexp-flags:unicode-v-flag` | codec | The v (Sets) mode is classified explicitly; on engines without v support, decoding falls back to u mode before giving up to an opaque marker. |

### `codec-string-exotic`

Exotic String Audit Codec — Audits strings containing exotic code points (lone surrogates, BOM, bidi controls, combining marks, NUL/NEL/line separators), keeping the raw code units byte-exact inside an audit envelope.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-string-exotic:lone-surrogates` | codec | Unpaired UTF-16 surrogate code units are preserved verbatim; JSON.stringify emits well-formed \uD800 escapes that parse back to the exact same code units. |
| `codec-string-exotic:bom-preserve` | codec | U+FEFF occurrences are counted and preserved byte-exact so leading BOM drift between record and replay is detectable. |
| `codec-string-exotic:bidi-controls` | codec | RTL/LTR marks and isolates (U+061C, U+200E/F, U+202A-E) are counted so invisible reflow attacks and direction flips surface in diffs. |
| `codec-string-exotic:invisible-chars` | codec | NUL, NEL (U+0085), U+2028/U+2029 separators, other C0/C1 controls, and combining marks are tallied in the audit block. |

### `codec-symbol-identity`

Symbol Identity Codec — Distinguishes registry symbols (Symbol.for) from well-known symbols and anonymous/described unregistered ones, restoring exact identity where the language allows it.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-symbol-identity:registry-symbols` | codec | Symbol.for-created symbols encode as { key } and decode through Symbol.for(key), restoring the exact same symbol identity. |
| `codec-symbol-identity:wellknown-symbols` | codec | Symbol.iterator and friends are matched by identity (not description) and revived as the same cross-realm well-known symbol. |
| `codec-symbol-identity:anonymous-opaque` | codec | Description-less symbols encode as an explicit opaque marker and decode to a fresh anonymous symbol — identity is honestly not recoverable. |
| `codec-symbol-identity:description-preserve` | codec | Described but unregistered symbols keep their description verbatim, so symbolic labels survive replay even though identity becomes a new symbol. |

### `codec-temporal-lite`

Temporal-lite Codec — Records Temporal date-times losslessly — canonical ISO string, calendar, timezone, offset (string plus parsed seconds) and scalar ISO fields — reviving via Temporal.from when available and a structured temporal-lite object otherwise.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-temporal-lite:iso-roundtrip` | codec | The canonical toString() ISO string is recorded and used for revival via Temporal.<Type>.from(iso), so the exact instant and calendar fields survive. |
| `codec-temporal-lite:offset-seconds` | codec | Zoned offsets are captured twice — the raw offset string (e.g. +05:30) and the parsed offsetSeconds (19800) — so diffs can compare either form without re-parsing. |
| `codec-temporal-lite:calendar-plain` | codec | Plain date-times record their calendar id (iso8601 recorded explicitly, not silently defaulted) plus the scalar getISOFields() view for direct field diffs. |
| `codec-temporal-lite:zoned-revive` | codec | ZonedDateTime values keep timezone and offset; decode revives them through Temporal.ZonedDateTime.from when Temporal exists, else a temporal-lite object with getISOFields()/toString() duck-compatibility. |

### `codec-typed-arrays`

Typed Array Codec — Records every typed-array constructor kind (Int8 through BigUint64, including clamped and float families) with per-element lossless encoding and width guards.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-typed-arrays:roundtrip` | codec | All eleven typed-array constructors round-trip: NaN, ±Infinity, and -0 elements go through the nested number encoding instead of vanishing as JSON null. |
| `codec-typed-arrays:bigint-arrays` | codec | BigInt64Array and BigUint64Array elements are encoded as the nested BigInt marker so 64-bit values survive JSON transport exactly. |
| `codec-typed-arrays:clamped-arrays` | codec | Uint8ClampedArray values (already clamped at construction) are flagged and re-clamped on revival, so 300/-5 reconstruct as 255/0 again. |
| `codec-typed-arrays:truncation-guard` | codec | Arrays beyond 65 536 elements record a truncated marker with the true length and revive at full length with zero-filled tails. |

### `codec-url`

URL Codec — Records URL and URLSearchParams values losslessly, preserving query ordering, empty params, and encoded characters.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-url:roundtrip` | codec | Encodes and decodes URL objects with href, search-params order, hash, and credentials intact. |
| `codec-url:query-order` | codec | URLSearchParams multi-value keys keep insertion order, including empty-value params like ?a=&b=1&a=2. |
| `codec-url:punycode-domains` | codec | Internationalized domains survive via serialized href (punycode ASCII form is canonical). |
| `codec-url:nonstandard-ports` | codec | Explicit ports, empty ports (:), and default-port elision are preserved exactly. |

### `codec-weakref`

Weak Collections Codec — Records WeakMap/WeakSet/WeakRef as presence markers with honest limitations: weak keys cannot be enumerated, so only existence and a deref target tag are captured.

| feature | kind | what it does |
| --- | --- | --- |
| `codec-weakref:weak-presence` | codec | WeakMap/WeakSet instances encode as { present: true } — the type survives replay even though no membership can be read without strong references. |
| `codec-weakref:weakref-target` | codec | WeakRef.deref() is probed safely: a live target records a type:constructor tag, a dead one records "dead", so liveness drift between record and replay is visible. |
| `codec-weakref:not-enumerable-honest` | codec | The encoding states outright that weak keys are not enumerable and GC timing is non-deterministic — no fake key inventories are recorded. |
| `codec-weakref:revive-as-empty` | codec | Decoding produces fresh empty WeakMap/WeakSet instances and a fresh WeakRef (to a dummy target), because target identity is fundamentally not serializable. |

## record (20 modules, 80 features)

### `record-async-lifetimes`

Async Lifetimes — Drains the microtask queue around recording, counts pending libuv handles against a pre-record baseline, tracks scheduled microtasks, and reports leaked handles to .ta/handle-leaks.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-async-lifetimes:microtask-drain` | utility | drainMicrotasks() awaits several setImmediate turns at record:before and record:after so queued microtask chains settle before counting. |
| `record-async-lifetimes:handle-count` | utility | Reads process._getActiveHandles().length as the pending-handle baseline and the final count (null-safe when the internal is missing). |
| `record-async-lifetimes:queue-microtask-hooks` | hook | Wraps the global queueMicrotask for the duration of the recording run to count scheduled microtasks, restoring the original on record:after / app:exit. |
| `record-async-lifetimes:leak-report` | hook | Writes .ta/handle-leaks.json with baseline vs final handles, leaked delta and a leak-suspected verdict, and warns when handles were retained. |

### `record-coverage-hooks`

Coverage Proxy — Counts distinct recorded inputs per unit (live on record:case, authoritative on record:after) and writes .ta/coverage-proxy.json, flagging units with thin evidence.

| feature | kind | what it does |
| --- | --- | --- |
| `record-coverage-hooks:distinct-inputs` | hook | Tracks the set of distinct case ids per unit — ids hash unit+input, so distinct ids approximate distinct inputs — both live and from the persisted file. |
| `record-coverage-hooks:unit-coverage` | hook | Writes .ta/coverage-proxy.json mapping every unit to {distinctInputs, total} after each recording run, merging live bus counts with the deduped file. |
| `record-coverage-hooks:thin-evidence-flag` | detector | Units with fewer than 3 distinct recorded inputs are flagged thinEvidence and listed in flaggedThinEvidence with a warning. |
| `record-coverage-hooks:input-diversity` | report | Computes distinct/total diversity ratios per unit and aggregates min/median/mean so monotonous recording sessions are visible in one number. |

### `record-determinism-audit`

Determinism Audit — Re-runs decoded recorded inputs through the original entry several times and reports any unit whose outputs differ across runs, using a stable stringify and per-unit flaky flags.

| feature | kind | what it does |
| --- | --- | --- |
| `record-determinism-audit:rerun-compare` | command | Each recorded input is decoded and re-invoked --runs times (default 3) through the provided --entry module; identical runs collapse, differing runs are captured. |
| `record-determinism-audit:nondet-report` | command | Writes .ta/determinism.json with divergent case ids, per-run output variants, timeout/throw markers and the examined-case count. |
| `record-determinism-audit:stable-stringify` | utility | Order-sensitive comparison key: sorted object keys, array order, explicit NaN/±Infinity/-0, bigint, Date, Map and Set forms. |
| `record-determinism-audit:flaky-flag` | command | Units with at least one divergent case are flagged as flaky; --strict turns any divergence into exit code 1 for CI gating. |

### `record-env-snapshot`

Environment Snapshot — Captures the process.env variable NAMES at record:before with values redacted (real values only under TA_ENV_RECORD=1) and writes a diff-ready, fingerprinted snapshot to .ta/env.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-env-snapshot:env-names` | hook | Records the sorted list of process.env variable names present at the moment recording starts. |
| `record-env-snapshot:value-redaction` | policy | Every value is stored as "<redacted>"; names matching secret/token/password/key patterns are redacted even when value recording is opted in. |
| `record-env-snapshot:optin-values` | policy | TA_ENV_RECORD=1 records real values for non-secret variables so evidence can be reproduced in controlled environments. |
| `record-env-snapshot:diff-ready` | detector | Stores a sha256 fingerprint over names+redacted values plus added/removed name diffs against the previous snapshot, so environment drift between runs is detectable. |

### `record-fd-snapshot`

FD Snapshot — Snapshots the open fd table per analyze run — kinds from /proc/self/fd targets, flags from /proc/self/fdinfo — and flags deleted-target and fds-per-case leak suspects against the recorded evidence.

| feature | kind | what it does |
| --- | --- | --- |
| `record-fd-snapshot:fd-table` | analyzer | Reads /proc/self/fd and resolves every descriptor target via readlink, emitting the table (capped at 256 entries) to .ta/fd-snapshot.json. |
| `record-fd-snapshot:fd-kinds` | analyzer | Classifies each fd as file, directory, socket, pipe, anon_inode, device, deleted or unknown and reports the kind histogram. |
| `record-fd-snapshot:fd-flags` | analyzer | Parses /proc/self/fdinfo flags (octal) into derived access mode (read/write/read-write) and append flag, plus the file position. |
| `record-fd-snapshot:leak-suspect` | detector | Flags fds targeting unlinked paths, fd counts over a 64 baseline, and fds-per-case ratios over 8 against cases.jsonl, as warn findings. |

### `record-harness-api`

Harness API Generator — Emits a ready-to-paste recording harness script that records evidence through taRecord() from "typescript-anything/api" in script mode.

| feature | kind | what it does |
| --- | --- | --- |
| `record-harness-api:harness-generate` | command | Builds a complete .mjs recording harness from the entry's callable exports (or --unit) and prints it to stdout or --out. |
| `record-harness-api:api-template` | command | The generated script imports { taRecord } from "typescript-anything/api" and accumulates the returned case counts, matching the documented harness API. |
| `record-harness-api:unit-args-mode` | command | --args-mode auto\|spread\|single picks whether inputs are argument arrays (spread) or single values, auto-detected from each unit's arity. |
| `record-harness-api:script-mode-doc` | utility | Every generated harness carries a header documenting standalone execution, TA_CASES_FILE, and `ta record --script` pipeline mode. |

### `record-input-shrinker`

Input Shrinker — Delta-debugging structural shrinker for recorded failing cases: greedy halving of arrays, strings and key sets producing a minimal candidate input report.

| feature | kind | what it does |
| --- | --- | --- |
| `record-input-shrinker:delta-debug` | command | Greedy ddmin-style pass that halves every eligible node per round and keeps a round only when the serialized size strictly shrinks. |
| `record-input-shrinker:array-shrink` | command | Arrays are halved element-wise (first half kept) down to a single element, with every reduction recorded as an array-halve step. |
| `record-input-shrinker:string-shrink` | command | Strings are halved character-wise down to one character, recorded as string-halve steps at their JSON path. |
| `record-input-shrinker:candidate-report` | command | Writes .ta/shrink.json with the encoded minimal candidate, per-round candidate previews and every shrink step for auditability. |

### `record-jsonl-append`

JSONL Append Stats — Tracks per-unit case counts live during recording and flushes an append-safe run history with file size, average case size and error ratio to .ta/record-stats.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-jsonl-append:per-unit-counts` | hook | Counts every record:case event per unit and merges the live tally with the authoritative cases.jsonl counts at flush time. |
| `record-jsonl-append:stats-flush` | hook | On record:after writes .ta/record-stats.json atomically (tmp+rename), preserving an append-safe history of up to 40 runs. |
| `record-jsonl-append:size-tracking` | hook | Tracks the cases.jsonl byte size plus average and largest serialized case for every run entry. |
| `record-jsonl-append:error-ratio` | hook | Computes the observed-error ratio (errors / total cases) per run, alongside per-unit error counts. |

### `record-merkle-chain`

Merkle Case Chain — Builds a sha256 hash chain over recorded case ids and exposes `ta merkle-verify` to prove the evidence file was not reordered, extended or truncated unnoticed.

| feature | kind | what it does |
| --- | --- | --- |
| `record-merkle-chain:chain-root` | hook | On record:after computes root = sha256(prevRoot "\n" caseId) over every case id and stores {root, count} in .ta/merkle.json. |
| `record-merkle-chain:tamper-evidence` | detector | Any insert, delete or reorder of cases changes the root; verify localizes the first divergent segment via stored intermediate checkpoint hashes. |
| `record-merkle-chain:verify-command` | command | `ta merkle-verify` recomputes the chain from cases.jsonl, diffs root and count against merkle.json, and explains grown/shrunk/mismatched states (exit 1 on mismatch). |
| `record-merkle-chain:incremental-append` | hook | When cases were only appended, the new root extends the previously stored root over the tail ids instead of rehashing the whole prefix; shrunk files trigger a full recompute. |

### `record-network-shape`

Network Shape — Records the shape of network call evidence alongside cases — per-URL hit counts, method and status-class histograms, and duration stats — flushed to .ta/network-shape.json and rendered as a report section.

| feature | kind | what it does |
| --- | --- | --- |
| `record-network-shape:url-tally` | hook | Every record:case scan walks the input/output/meta trees for http(s) strings, href fields and codec-url rows, tallying hits per URL. |
| `record-network-shape:method-histogram` | hook | Methods are collected from explicit method fields and route-shaped unit labels (GET /users…) into a per-URL and global method histogram. |
| `record-network-shape:status-classes` | hook | Numeric status fields (100–599) are tallied per URL and rolled up into 2xx/3xx/4xx/5xx class histograms. |
| `record-network-shape:duration-stats` | report | Per-URL and overall duration stats (min/max/avg/p50/p95) from duration fields are flushed to .ta/network-shape.json and rendered in the report section. |

### `record-process-metrics`

Process Metrics — Samples CPU usage, rss/heap and GC counts alongside every recorded case, then flushes a per-run window summary to .ta/process-metrics.json and renders it as a report section.

| feature | kind | what it does |
| --- | --- | --- |
| `record-process-metrics:cpu-samples` | hook | Every record:case event samples user+system CPU microsecond deltas against the previous case, so per-case CPU cost is directly visible. |
| `record-process-metrics:rss-window` | hook | rss, heapUsed and external are tracked per case and summarized as min/max/avg over the recording window, with per-unit sample counts. |
| `record-process-metrics:gc-count` | hook | A perf_hooks PerformanceObserver counts gc entries during the run with a per-kind breakdown (major/minor/incremental/weakcb) and total GC duration. |
| `record-process-metrics:window-summary` | report | record:after flushes window duration, cpu ratio (CPU µs / wall ms), sample totals and GC stats atomically to .ta/process-metrics.json and a report section renders them. |

### `record-redact-secrets`

Redact Secrets — Regex-scrubs private keys, bearer tokens, JWTs, AWS-style AKIA keys and secret assignments out of encoded cases before they settle on disk, leaving an audit trail in .ta/redaction.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-redact-secrets:secret-patterns` | policy | Ordered pattern set covering secret-bearing assignments (api_key=…, password: …) that scrubs matching substrings inside any recorded string value. |
| `record-redact-secrets:bearer-scrub` | policy | Authorization-style Bearer tokens and JWT-looking three-part strings are replaced with [REDACTED-BEARER]/[REDACTED-JWT] tokens. |
| `record-redact-secrets:key-scrub` | policy | PEM/RSA private key blocks and AWS-style AKIA/ASIA access key ids are replaced before evidence is archived, including nested copies. |
| `record-redact-secrets:audit-trail` | hook | Writes .ta/redaction.json listing every scrubbed case id, the JSON path and pattern of each hit plus per-pattern totals; case ids stay stable on purpose (pre-scrub derivation is documented). |

### `record-rotation-retention`

Rotation & Retention — Rotates oversized cases.jsonl evidence into gzip archives, enforces an archive retention list and disk quota, and records every decision in .ta/rotation.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-rotation-retention:gzip-rotation` | hook | When cases.jsonl exceeds the threshold it is archived to .ta/cases-<timestamp>.jsonl.gz via zlib gzipSync, integrity-verified by gunzipping back to the original byte length. |
| `record-rotation-retention:size-threshold` | policy | Rotation triggers above TA_ROTATE_MB (default 2MB); with TA_ROTATE_TRUNCATE=1 the original file is emptied only after the archive passes its integrity check. |
| `record-rotation-retention:retention-list` | policy | Keeps the newest TA_RETENTION (default 8) archives per run and prunes older ones, tracked in rotation.json history. |
| `record-rotation-retention:disk-quota-audit` | detector | Sums archive bytes against TA_DISK_QUOTA_MB (default 64MB) and prunes oldest-first when the quota is exceeded, recording what was removed. |

### `record-sampling`

Structured Sampling Grid — Corpus that walks a deterministic grid of string lengths × value types, so recording covers every length-rung/type-cell combination over time.

| feature | kind | what it does |
| --- | --- | --- |
| `record-sampling:sampling-grid` | corpus | Every corpus draw advances one cell of the length × type grid, cycling through the full matrix without repeats until it wraps. |
| `record-sampling:length-ladder` | generator | Sizes walk the 0,1,2,4,8,16,32,64,128 ladder so empty, tiny and long payloads all get sampled. |
| `record-sampling:type-matrix` | generator | Types cycle through string, number (with NaN/-0/MAX_SAFE bounds), boolean, null, array, object, unicode and mixed composite cells. |
| `record-sampling:deterministic-seq` | generator | Cell order comes from a per-run counter and string contents from the pipeline rng: the same fuzz seed replays the identical sampling sequence. |

### `record-schema-infer`

Schema Inference — Builds a per-unit union JSON-schema sketch of recorded encoded inputs (typeof per field, key presence, samples) after each recording run into .ta/schema.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-schema-infer:per-unit-schema` | hook | Groups encoded inputs by unit and sketches each unit's root type union, top-level key set and array length profile from the full recorded history. |
| `record-schema-infer:union-types` | analyzer | Every field accumulates the set of observed JSON kinds (null/boolean/number/string/array/object), producing honest unions instead of single guessed types. |
| `record-schema-infer:optional-keys` | analyzer | A key is marked optional when its presence count is below the unit's case count — direct evidence for TS optional properties during porting. |
| `record-schema-infer:sample-values` | report | Keeps up to three observed primitive samples per field (strings trimmed to 24 chars) so the sketch doubles as a fixture catalog. |

### `record-seeded-prng`

Seeded PRNG Structures — Corpus deriving a private xorshift32 seed from the pipeline rng and generating random JSON-ish structures (numbers, strings, arrays, objects) that are fully reproducible per seed.

| feature | kind | what it does |
| --- | --- | --- |
| `record-seeded-prng:xorshift-gen` | generator | A local xorshift32 implementation (no ambient Math.random) drives every draw after a seed is derived from the pipeline rng. |
| `record-seeded-prng:json-shapes` | generator | Generates nested JSON-serializable structures — numbers, strings, booleans, null, arrays and objects — to depth 3 with bounded widths. |
| `record-seeded-prng:reproducible-seed` | generator | The derived uint32 seed is embedded as $prngSeed on object-shaped outputs, so any recorded case carries the exact seed needed to regenerate its family. |
| `record-seeded-prng:negative-zeros` | generator | Roughly 8% of numeric leaves are -0 (Object.is-distinct from 0), exercising minus-zero-sensitive codecs and diff rules. |

### `record-signal-capture`

Signal Capture — Captures signals received during recording with handler counts and disposition tracking, restores default dispositions for unhandled signals, and flushes the capture table to .ta/signals.json with a report section.

| feature | kind | what it does |
| --- | --- | --- |
| `record-signal-capture:signal-probes` | hook | record:before arms probes for SIGINT, SIGTERM, SIGHUP, SIGUSR2 and SIGWINCH; every delivery is recorded with an ISO timestamp and the signal name. |
| `record-signal-capture:handler-census` | hook | For each probed signal the pre-existing listener count is captured before installation and recorded again with each delivery, showing how many user handlers ran. |
| `record-signal-capture:disposition-restore` | policy | Signals with zero user handlers get the default disposition restored: the probe is removed and the signal re-raised once (guarded, exitCode 128+signo fallback), so capture never swallows Ctrl+C. |
| `record-signal-capture:replay-safe-report` | report | record:after removes remaining probes, flushes the capture table to .ta/signals.json and a report section renders it — replay reads evidence only, it never re-delivers signals or re-invokes handlers. |

### `record-size-guards`

Case Size Guards — Audits the encoded size of every recorded case against a byte budget and flushes the oversized list plus top offenders to .ta/oversized.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-size-guards:size-audit` | hook | Measures the exact UTF-8 byte length of every cases.jsonl line (and live payloads on record:case) after each recording run. |
| `record-size-guards:budget-guard` | policy | Compares each case against the per-case budget (TA_CASE_BUDGET env, default 64KB) — larger cases are listed and warned about. |
| `record-size-guards:oversized-report` | hook | Writes .ta/oversized.json with budgetBytes, totals, malformed-line count and up to 100 oversized case references. |
| `record-size-guards:top-offenders` | report | Ranks the ten largest cases by encoded bytes regardless of budget so size regressions are visible even when nothing is strictly oversized. |

### `record-stack-fingerprint`

Stack Fingerprints — Hashes stack fingerprints of observed errors into counted sets during recording and flushes a per-fingerprint census (top frames, unique errors, duplication) to .ta/stack-fingerprints.json.

| feature | kind | what it does |
| --- | --- | --- |
| `record-stack-fingerprint:fingerprint-count` | hook | Counts every observed error fingerprint — live from record:case events and from cases.jsonl error rows including full cause chains. |
| `record-stack-fingerprint:unique-errors` | analyzer | Aggregates unique name+first-message-line signatures so repeated deep errors collapse into one entry. |
| `record-stack-fingerprint:top-frames` | report | Ranks fingerprints by occurrence with the error name, first message line and unit — the hottest throw sites in the evidence. |
| `record-stack-fingerprint:dedupe-audit` | detector | Reports the total-errors vs unique-fingerprints duplication ratio and flags fingerprints occurring 5+ times as high-duplication error sites. |

### `record-virtual-clock`

Virtual Clock — Virtual-clock utilities and guards: TA_EPOCH-offset now(), Date.now monotonic/drift audits around recording, and a corpus of Date boundary values.

| feature | kind | what it does |
| --- | --- | --- |
| `record-virtual-clock:epoch-offset` | utility | now() adds the TA_EPOCH millisecond offset when set, giving recordings a movable virtual wall clock without patching Date. |
| `record-virtual-clock:boundary-dates` | corpus | Corpus walking Date edges — 1970/-1ms, Y2038 second boundaries, leap day, US/EU DST transitions, year 9999 and the ±8.64e15 ECMAScript limits. |
| `record-virtual-clock:monotonic-audit` | hook | Samples Date.now at every record:case event and flags any backwards step in .ta/clock-audit.json. |
| `record-virtual-clock:fake-now-guard` | detector | Compares wall-clock delta against performance.now delta over the recording run; a drift beyond 2s is reported as a suspected monkey-patched/frozen clock. |

## diff (16 modules, 64 features)

### `diff-array-editscript`

Edit Script (LCS) — ta edit-script: minimal LCS-based insert/delete/keep script between two JSON or JSONL files, written to .ta/edit-script.json.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-array-editscript:lcs-ops` | command | Classic dynamic-programming longest-common-subsequence over stable canonical element forms. |
| `diff-array-editscript:insert-delete-ops` | command | Emits keep, insert (with bIndex), and delete (with aIndex) operations with the original values attached. |
| `diff-array-editscript:json-file-input` | command | Reads --a and --b as whole-file JSON, falling back to line-wise JSONL; JSON scalars become single-element sequences. |
| `diff-array-editscript:minimal-report` | command | Writes .ta/edit-script.json with per-op counts and editDistance = inserts + deletes, the minimal script size. |

### `diff-depth-cycle`

Depth-Capped Cycle Diff — Bounded-depth structural equality for self- and mutually-referential structures, plus a cyclic-input corpus.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-depth-cycle:cycle-eq` | detector | Cyclic pairs compare structurally through recurse with an in-progress pair guard that breaks re-entrant edges without false divergence. |
| `diff-depth-cycle:depth-cap` | detector | Beyond 64 levels of cyclic expansion the rule assumes equality — documented limited-depth tradeoff mirroring record.maxDepth. |
| `diff-depth-cycle:self-ref-gen` | corpus | Corpus objects with o.self = o plus randomized leaf payloads for cycle-aware diffing under fuzz. |
| `diff-depth-cycle:mutual-ref-gen` | corpus | Corpus pairs wired x.peer = y / y.peer = x and self-containing arrays for mutual-reference coverage. |

### `diff-float-tolerance`

Float Tolerance (1e-6) — Widens numeric tolerance to a 1e-6 relative epsilon with an absolute floor, subnormal guard, and exponent clamping.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-float-tolerance:rel-eps-1e-6` | detector | Numbers compare equal when \|a-b\| <= 1e-6 * max(\|a\|,\|b\|) — three orders of magnitude looser than the core 1e-9 profile. |
| `diff-float-tolerance:absolute-floor` | detector | Differences at or below 1e-12 compare equal regardless of magnitude, rescuing near-zero pairs where relative epsilon collapses. |
| `diff-float-tolerance:subnormal-guard` | detector | Pairs below the smallest normal double (~2.2e-308) are compared against a budget of four subnormal ULPs instead of a relative epsilon. |
| `diff-float-tolerance:exponent-clamp` | detector | The epsilon scale is clamped to Number.MAX_VALUE so MAX_VALUE-sized operands cannot overflow the tolerance computation. |

### `diff-json-patch`

JSON Patch (RFC 6902) — ta json-patch: RFC-6902 add/remove/replace operations with JSON-pointer paths between two JSON documents.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-json-patch:rfc6902-ops` | command | Emits a conforming add/remove/replace operation list that transforms document --a into document --b. |
| `diff-json-patch:json-pointer` | command | Every operation path uses RFC-6902 pointer syntax with ~0/~1 token escaping for keys containing ~ or /. |
| `diff-json-patch:add-remove-replace` | command | Object keys get remove/add ops, equal-length arrays get positional replace ops, unequal-length arrays get LCS add/remove ops with application-safe index ordering. |
| `diff-json-patch:move-copy-unsupported-honest` | command | The artifact explicitly records that move/copy test ops are never emitted: add+remove is semantically complete and identity tracking is out of scope. |

### `diff-json-pointer`

JSON Pointer Utilities — RFC-6902 pointer parse/escape utilities with a pointer-escape torture corpus and a drill-down diff rule.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-json-pointer:pointer-escape` | utility | Escapes and unescapes ~0/~1 tokens exactly per RFC-6902; keys like "a~b" and "c/d" round-trip through pointers. |
| `diff-json-pointer:drill-down` | detector | A DiffRule resolving each side's ptr into its own target and comparing the pointed values through the full rule chain. |
| `diff-json-pointer:array-index-pointer` | utility | Strictly-numeric array indices resolve element-wise; the RFC "-" append token and out-of-range indices are flagged as unresolvable. |
| `diff-json-pointer:root-pointer` | utility | '' and '#' resolve to the entire target document, so a root-level comparison still flows through the rule chain. |

### `diff-key-order`

Key Insertion Order — Compares plain-object key insertion sequences: reports moved keys, flags them in strict mode, equal-with-annotation otherwise.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-key-order:key-sequence` | detector | Claims object pairs whose key sets are identical but whose insertion sequences differ, and compares them positionally. |
| `diff-key-order:moved-keys` | detector | Lists every key that changed insertion index (a:0→2 notation) in the comparison annotation. |
| `diff-key-order:insertion-order` | detector | With ignoreKeyOrder=false, reordered keys are a divergence — strictness the sorted-key core comparison cannot express. |
| `diff-key-order:sort-normalize` | utility | Key sets are verified equal through a sorted canonical key sequence before the pair is claimed. |

### `diff-known-ledger`

Known-Diffs Ledger — ta known-diffs: the known-divergences ledger (list/add/remove) with a REQUIRED reason field, plus waiver counting during diff runs.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-known-ledger:ledger-add` | command | ta known-diffs add --case <id> --reason <text> [--rule <id>] [--by <name>] upserts an entry (replace on duplicate caseId) into .ta/known-diffs.json. |
| `diff-known-ledger:ledger-list` | command | ta known-diffs lists every entry with its caseId, ruleId, author, and truncated reason. |
| `diff-known-ledger:reason-required` | policy | add exits with code 2 unless --reason is a non-empty string — a waiver without a reason is an unreviewed divergence. |
| `diff-known-ledger:waiver-count` | hook | diff:case marks divergent cases present in the ledger as waived; diff:after writes the waived/new tally to .ta/known-diffs-run.json. |

### `diff-map-order`

Map Order Semantics — Compares Maps as entry multisets by default, and detects the first-divergence entry index in order-sensitive mode.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-map-order:entry-multiset` | detector | Maps are equal when their canonical [key,value] entry multisets match, regardless of insertion order. |
| `diff-map-order:key-order-strict` | detector | With setOrderInsensitive=false, differing entry key sequences are flagged as divergent. |
| `diff-map-order:first-divergence` | detector | Order-sensitive mode reports the exact entry index where the two key sequences first differ. |
| `diff-map-order:size-guard` | detector | Differing Map sizes fail immediately with a size annotation before any canonicalization work. |

### `diff-minus-zero`

IEEE Minus-Zero — Enforces -0 !== +0 through the Object.is sign-bit check when minusZeroStrict is on, with IEEE-754 explanations.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-minus-zero:ieee-minus-zero` | detector | In strict mode a -0/+0 pair is a divergence because IEEE-754 keeps a distinct sign bit that Object.is can detect. |
| `diff-minus-zero:pluszero-eq` | detector | +0 vs +0 and -0 vs -0 stay equal in strict mode — no sign-bit difference exists to enforce. |
| `diff-minus-zero:signbit-explain` | detector | Every flagged pair carries an annotation explaining the observable consequences (1/-0 = -Infinity, atan2(-0,-1) = -π, JSON.stringify drops the sign). |
| `diff-minus-zero:strict-toggle` | policy | The rule activates only when diff.minusZeroStrict is set, so the exact profile turns it on and float/loose leave it dormant. |

### `diff-nan-classes`

NaN Classes — Classifies NaN vs NaN, NaN vs finite numbers, and ±0 pairs, with IEEE-754 payload-blindness reporting.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-nan-classes:nan-eq` | detector | Two NaNs compare equal under the float profile; in exact mode (nanEquals=false) the pair is flagged instead. |
| `diff-nan-classes:nan-vs-num` | detector | NaN against any finite number is a value-class mismatch and always divergent, in every profile. |
| `diff-nan-classes:minuszero-note` | detector | -0 vs +0 compares equal with a path annotation stating that strict mode (minusZeroStrict) would flag the exact same path. |
| `diff-nan-classes:payload-blindness` | detector | Inspects the raw 64-bit NaN payload through a Float64/Uint32 union view; differing payloads are reported even though JS comparison semantics cannot observe them. |

### `diff-semantic-comments`

Semantic Comments — Treats code-shaped strings as equal after stripping comments and folding whitespace, gated by conservative code-shape and literal-safety checks.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-semantic-comments:comment-strip` | detector | Removes /* … */ and // … comments with a string-literal-aware scanner so literals containing comment markers survive. |
| `diff-semantic-comments:whitespace-fold` | detector | Collapses whitespace runs to single spaces and trims, so indentation and break-count differences vanish — token spacing like `x = 1` vs `x=1` is deliberately NOT folded. |
| `diff-semantic-comments:code-shape-guard` | policy | Only strings that look like code (keywords or structural punctuation density) are ever stripped — prose and URLs never qualify. |
| `diff-semantic-comments:conservative-gate` | policy | A comment marker must be present AND the string-literal sequence must be identical on both sides; otherwise the pair is left to the core string comparison. |

### `diff-set-order`

Set Order Insensitivity — Compares Sets as canonical multisets: order-agnostic, with size/cardinality and duplicate-count checks.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-set-order:multiset-eq` | detector | Sets are equal when their canonical element multisets match exactly, regardless of insertion order. |
| `diff-set-order:cardinality` | detector | Differing Set sizes fail immediately with a cardinality annotation before canonicalization work. |
| `diff-set-order:dup-count` | detector | Distinct elements that canonicalize identically are counted per side — duplicate groups are reported, never silently deduplicated. |
| `diff-set-order:order-agnostic` | detector | Set insertion order never affects the verdict; {1,2} and {2,1} are the same Set mathematically and compare equal. |

### `diff-severity-matrix`

Severity Matrix — Classifies every divergence reason into fatal/warn/info via reason-string heuristics and writes .ta/severity.json.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-severity-matrix:reason-classify` | hook | Ordered reason-string heuristics (fatal → info → warn) assign a severity to every flagged case; the pattern matrix is written into the artifact. |
| `diff-severity-matrix:fatal-type-mismatch` | hook | Type mismatches, kind mismatches, one-side-threw, error mismatches, missing keys/rows and hole mismatches are fatal. |
| `diff-severity-matrix:warn-numeric` | hook | Numeric epsilon, relEps, NaN and -0 reasons, dates, collection sizes, array lengths, and unclassified reasons land on warn. |
| `diff-severity-matrix:info-normalization` | hook | Normalization-family reasons — normalized, unicode, invisible zero-width, comments, whitespace, order-insensitivity — land on info. |

### `diff-string-invisible`

Invisible String Tolerance — Tolerates zero-width-only string differences with reporting; flags bidi/RTL-mark-only differences and audits marks in accepted pairs.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-string-invisible:zero-width-tolerant` | detector | Strings differing only in U+200B/200C/200D/U+FEFF/U+2060 compare equal with an annotation listing every ignored character. |
| `diff-string-invisible:bom-tolerant` | detector | A difference that is nothing but a leading U+FEFF byte-order mark is tolerated with a dedicated note. |
| `diff-string-invisible:invisible-report` | detector | Accepted pairs are annotated with per-character counts of each ignored zero-width code point on both sides. |
| `diff-string-invisible:rtl-mark-audit` | detector | Bidi control marks (U+200E/U+200F/U+061C) are never tolerated — differences consisting only of them are flagged, and their presence in accepted pairs is audited. |

### `diff-tolerance-profiles`

Tolerance Profiles — ta profiles: lists the exact/float/loose/perf diff tolerance presets with every option each one toggles.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-tolerance-profiles:profile-list` | command | Renders every preset with its full DiffOptions toggles and design notes, and writes them to .ta/profiles.json. |
| `diff-tolerance-profiles:exact-strict` | command | Documents the byte-exact profile: zero epsilon, NaN and -0 flagged, key/collection order strict, no normalization. |
| `diff-tolerance-profiles:loose-1e-6` | command | Documents the loose profile: 1e-6 relative epsilon plus all-four-forms unicode fallback and zero-width tolerance. |
| `diff-tolerance-profiles:perf-skip-types` | command | Documents the perf profile: normalization off and guidance to disable gate typecheck/tests for the fastest honest run. |

### `diff-unicode-normalize`

Unicode Normalize (all forms) — Strings are equal when any of NFC/NFD/NFKC/NFKD makes them identical, with homoglyph and combining-order annotations.

| feature | kind | what it does |
| --- | --- | --- |
| `diff-unicode-normalize:nfc-nfd-eq` | detector | Strings equal under NFC or NFD are accepted — canonical composition/reordering differences are tolerated. |
| `diff-unicode-normalize:all-forms-fallback` | detector | Tries NFC, NFD, NFKC, and NFKD in order instead of the single configured core form, accepting a pair if any form matches. |
| `diff-unicode-normalize:homoglyph-warn` | detector | Pairs that match only under a compatibility form (NFKC/NFKD) — ①/1, ﬁ/fi, Ａ/A — are accepted with a visual-spoofing warning. |
| `diff-unicode-normalize:combining-order` | detector | Differences that vanish under canonical normalization are reported as combining-mark composition/order differences only. |

## fuzz (24 modules, 102 features)

### `fuzz-calendar-edges`

Calendar Edges Fuzzer — Adversarial calendar dates — leap centuries, month-end overflow, ISO week seams, negative epochs, and the two-digit-year trap — each carrying Date-computed ground truth.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-calendar-edges:leap-days` | corpus | Feb 28/29/30 across 1900/2000/2100/2400 with the 4-100-400 rule and expected rollover dates. |
| `fuzz-calendar-edges:month-ends` | corpus | Day 0/28/29/30/31/32 at every month index seam with the rollover date a silent port would corrupt. |
| `fuzz-calendar-edges:iso-weeks` | corpus | Year-boundary dates whose ISO week-year differs from the calendar year, with computed week numbers. |
| `fuzz-calendar-edges:epoch-negative` | corpus | Pre-1970 negative millisecond timestamps, the two-digit-year 1900 trap, and out-of-range Invalid Dates. |

### `fuzz-collection-shapes`

Collection Shapes Fuzzer — Map/Set key semantics: NaN and -0 collapse under SameValueZero, identity keys stay distinct, LRU re-set order, and empty collections.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-collection-shapes:nan-map-keys` | corpus | NaN spellings collapsing into one key in both Map and Set. |
| `fuzz-collection-shapes:minuszero-key` | corpus | 0 and -0 as one key with Object.is verdicts recorded. |
| `fuzz-collection-shapes:identity-keys` | corpus | Structurally-equal distinct objects, shared references, and self-keyed Maps. |
| `fuzz-collection-shapes:empty-collections` | corpus | Fresh, delete-to-empty, and LRU re-set ordering with computed iteration order. |
| `fuzz-collection-shapes:case-stats` | hook | Subscribes to fuzz:case and tallies fired/threw counts for this module's corpora into the store. |

### `fuzz-date-dst`

DST / Zone Fuzzer — Nonexistent and ambiguous DST local times, quarter-hour zone offsets, Etc/GMT sign inversion, and offset-vs-instant parsing pairs.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-date-dst:nonexistent-hour` | corpus | Spring-forward gap times with the transition boundary instant. |
| `fuzz-date-dst:ambiguous-hour` | corpus | Fall-back fold times carrying both valid UTC instants. |
| `fuzz-date-dst:exotic-offsets` | corpus | +05:45 Kathmandu, +12:45 Chatham, -09:30 Marquesas, and more quarter-hour zones. |
| `fuzz-date-dst:gmt-plus-14` | corpus | UTC+14 as Etc/GMT-14 / Kiritimati and the nonexistent Etc/GMT+14 label. |
| `fuzz-date-dst:case-stats` | hook | Subscribes to fuzz:case and tallies fired/threw counts for this module's corpora into the store. |

### `fuzz-date-leap`

Leap / Calendar Fuzzer — Leap-day validity across century rules, the missing year zero, 10000-year rollover, epoch edges, and rolling out-of-range components.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-date-leap:leap-days` | corpus | Feb 29 across leap rules with the silent Mar 1 roll resolved live. |
| `fuzz-date-leap:no-year-zero` | corpus | ISO 0000 / -000001 spellings and JS year 0 = 1 BCE semantics. |
| `fuzz-date-leap:epoch-edges` | corpus | Epoch ±1ms, ±1 day, and the 275760 ceiling one millisecond from Invalid. |
| `fuzz-date-leap:month-rollover` | corpus | Month 13, day 0/32, hour 25, minute 61, second 60 rolling to real dates. |

### `fuzz-error-subclasses`

Error Subclasses Fuzzer — Exotic error subclasses to throw — deep prototype chains, ES2022 cause chains with cycles, name shapes that lie, and frozen instances that resist patching.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-error-subclasses:subclass-shapes` | corpus | Depth-2/3 prototype chains and Symbol.toStringTag dress-ups whose toStringTag disagrees with instanceof. |
| `fuzz-error-subclasses:cause-chains` | corpus | ES2022 cause links 2-5 deep, non-error causes, and a self-referential cause cycle for cycle-safe serialization. |
| `fuzz-error-subclasses:name-shapes` | corpus | Instance names shadowing the prototype, numeric/empty names, and getters whose value alternates between reads. |
| `fuzz-error-subclasses:frozen-instances` | corpus | Frozen and sealed errors with read-only messages, verified via isFrozen/isSealed at generation time. |

### `fuzz-gzip-bomb`

Gzip Bomb Fuzzer — Generates real gzip bomb streams (flat, nested, multi-member) and corrupted look-alikes, each with a declared inflation budget, measured ratio, and the refusal verdict a budget guard must reproduce.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-gzip-bomb:bomb-shapes` | corpus | Flat, depth-2/3 nested, and multi-member gzip bombs built with real zlib streams, not byte sketches. |
| `fuzz-gzip-bomb:budget-metadata` | corpus | Every case declares an inflation budget (4 KB..1 MB) the downstream guard is expected to enforce. |
| `fuzz-gzip-bomb:ratio-check` | corpus | Measured compressed/uncompressed amplification ratio per case, compared against a declared maxRatio. |
| `fuzz-gzip-bomb:refuse-verdict` | detector | Each case precomputes refuse/accept with a human-readable reason — truncated, bad-magic, over-budget, or over-ratio. |

### `fuzz-intl-segments`

Intl Segments Fuzzer — Intl.Segmenter edge inputs — combining stacks, jamo, CR LF, ZWJ families, regional indicators, and tag flags — each with the measured grapheme count a correct segmentation must reproduce.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-intl-segments:grapheme-count` | corpus | Every case carries UTF-16 units, code points, and the grapheme count measured with a live Intl.Segmenter at generation time. |
| `fuzz-intl-segments:combining-marks` | corpus | Stacked combining marks, Hangul jamo runs, and CR LF pairs where all three counting models disagree. |
| `fuzz-intl-segments:zwj-sequences` | corpus | Intact emoji families, tone-modified chains, and broken sequences with dangling or leading joiners. |
| `fuzz-intl-segments:flags` | corpus | Regional pairs, odd runs, half indicators, England tag-sequences, and malformed tag lists. |

### `fuzz-iso-parsing`

ISO Parsing Fuzzer — Lenient ISO spellings, comma decimal seconds, 24:00 midnight, space separators, and offsets with seconds.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-iso-parsing:lax-forms` | corpus | Single-digit fields, separator-less basic form, and omitted seconds with agreement verdicts. |
| `fuzz-iso-parsing:comma-decimals` | corpus | ',' vs '.' fractional seconds — same ISO legality, different engine acceptance. |
| `fuzz-iso-parsing:midnight-24` | corpus | '24:00' as next-day midnight with its equality verdict against tomorrow's 00:00. |
| `fuzz-iso-parsing:space-separator` | corpus | Space-for-T spellings and ISO-legal offsets-with-seconds that engines reject. |

### `fuzz-json-exotic`

Exotic JSON Fuzzer — Duplicate keys, __proto__ payloads, Infinity-producing number literals, BOM-prefixed text, top-level scalars, and capped-depth arrays.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-json-exotic:duplicate-keys` | corpus | Plain and escape-colliding duplicate keys with last-wins verdicts. |
| `fuzz-json-exotic:proto-keys` | corpus | __proto__ and constructor.prototype text shapes and their own-property parse semantics. |
| `fuzz-json-exotic:number-overflow` | corpus | '1e999' to Infinity and back to null through JSON.stringify. |
| `fuzz-json-exotic:bom-json` | corpus | BOM-prefixed text, top-level scalars, the empty key, and ~200-deep arrays. |
| `fuzz-json-exotic:case-stats` | hook | Subscribes to fuzz:case and tallies fired/threw counts for this module's corpora into the store. |

### `fuzz-locale-german`

German Collation Fuzzer — ß folding, umlaut collation vs code points, phonebook-vs-dictionary verdicts, and case-ignorable first letters.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-locale-german:ss-fold` | corpus | ß/SS/ss pairs whose naive and German-aware case folds disagree. |
| `fuzz-locale-german:umlaut-order` | corpus | Pairs whose code-point order disagrees with de-DE dictionary order. |
| `fuzz-locale-german:phonebk` | corpus | Handpicked pairs whose comparison verdict flips under de-DE-u-co-phonebk. |
| `fuzz-locale-german:case-ignorable` | corpus | a/A/ä/Ä groups that collation treats as one family while === sees four. |

### `fuzz-locale-turkish`

Turkish / Locale Casing Fuzzer — Turkish İ/ı casing traps, German ß→SS folds, and Greek final-sigma context casing, with observed maps recorded.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-locale-turkish:turkish-i` | corpus | i/I/İ/ı words and permutations with naive vs tr-locale case maps. |
| `fuzz-locale-turkish:dotless-ı` | corpus | Equality that flips between folds and the precomposed/decomposed İ pair. |
| `fuzz-locale-turkish:sharp-s` | corpus | ß and ẞ words whose uppercase is a two-character expansion. |
| `fuzz-locale-turkish:final-sigma` | corpus | ς/σ/Σ context casing where round-trips lose the final form. |

### `fuzz-module-specifiers`

Module Specifier Fuzzer — Import specifier hazards — root escapes, case collisions, homoglyph and NFC/NFD confusables, extension traps — each case computing the hazard flags a correct resolver must reproduce.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-module-specifiers:relative-escape` | corpus | Specifiers that climb above the package root, with encoded dots and backslash separators flagged by computed hazard bits. |
| `fuzz-module-specifiers:case-collisions` | corpus | Case-swapped package names and local paths that resolve only on case-folding filesystems. |
| `fuzz-module-specifiers:unicode-confusables` | corpus | Cyrillic look-alikes smuggled into Latin names and NFC/NFD-distinct paths, detected by script-mixing at generation time. |
| `fuzz-module-specifiers:extension-hazards` | corpus | Bare, .js-maps-to-.ts, directory, query, and doubled-extension traps with explicit resolution expectations. |

### `fuzz-numeric-division`

Numeric Division Fuzzer — INT_MIN/-1 BigInt wraps, ±0 division sign traps, trunc-vs-floor on negatives, and dividend-signed modulo.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-numeric-division:bigint-wrap` | corpus | -(2^63)/-1 and -(2^31)/-1 quotients that wrap when narrowed through BigInt.asIntN. |
| `fuzz-numeric-division:div-by-minuszero` | corpus | Signed-zero operand pairs producing ±Infinity and NaN under one operator. |
| `fuzz-numeric-division:trunc-floor-neg` | corpus | Negative values where trunc, floor, ceil, and round disagree, including trunc → -0. |
| `fuzz-numeric-division:modulo-sign` | corpus | (-5)%3 → -2 and 5%(-3) → 2 — the dividend-signed remainder with both quotient identities. |

### `fuzz-numeric-float-print`

Float Printing Fuzzer — Adversarial doubles: 0.1+0.2, notation switch points, radix reprs, denormals, -0/NaN equality, and safe-integer edges.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-numeric-float-print:denormal` | corpus | 5e-324-class values that flush to zero under halving and still round-trip through String(). |
| `fuzz-numeric-float-print:exponential-form` | corpus | Switch points at 1e-7 and 1e21 plus radix conversions that expose binary mantissas. |
| `fuzz-numeric-float-print:minus-zero` | corpus | -0 printing as "0", Object.is verdicts, and NaN payloads equal only to themselves. |
| `fuzz-numeric-float-print:safe-int-edges` | corpus | MAX_SAFE_INTEGER ±1 and ±2, where adjacent integers collapse into the same double. |

### `fuzz-numeric-parse`

Numeric Parsing Fuzzer — Parser-divergent numeric strings: radix-dependent prefixes, ECMAScript whitespace, overflow to Infinity, and BigInt-only separators.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-numeric-parse:radix-traps` | corpus | Hex prefixes under radix 16/10/default and legacy-octal lookalikes. |
| `fuzz-numeric-parse:overflow-parse` | corpus | '1e999' to Infinity and '-0.0e-0' to -0 with their JSON null-form. |
| `fuzz-numeric-parse:literal-prefixes` | corpus | 0b/0o/0x spellings through Number, BigInt, and parseInt at once. |
| `fuzz-numeric-parse:whitespace-signs` | corpus | NBSP/FEFF/LS/PS leading whitespace plus signs and trailing garbage that split the parsers. |
| `fuzz-numeric-parse:case-stats` | hook | Subscribes to fuzz:case and tallies fired/threw counts for this module's corpora into the store. |

### `fuzz-prototype-pollution`

Prototype Pollution Fuzzer — __proto__ spelling traps, merge-shaped pollution payloads, null-prototype objects, and constructor chains — all per-instance, never touching shared prototypes.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-prototype-pollution:proto-payload` | corpus | Literal, computed, and defineProperty __proto__ shapes with live own-versus-chain verdicts. |
| `fuzz-prototype-pollution:create-null` | corpus | Null-prototype objects whose String coercion throws and which lack inherited methods. |
| `fuzz-prototype-pollution:merge-shapes` | corpus | target/source pairs and dot-path payloads that pollute naive deep-merge implementations. |
| `fuzz-prototype-pollution:ctor-prototype` | corpus | Instances with inherited fields through a local constructor chain, with instanceof verdicts. |

### `fuzz-redos-budget`

ReDoS Budget Fuzzer — Runs adversarial regex shapes through a miniature backtracker with a hard step budget (the timeout guard) and gates project sources on nested-quantifier regex literals, classifying every finding.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-redos-budget:patterns` | corpus | Nested quantifiers, overlapping alternations, and flat controls, each with input, anchors, and a declared step budget. |
| `fuzz-redos-budget:budget` | utility | Every corpus case declares its step budget; measured steps are recorded next to it so overruns are visible in evidence. |
| `fuzz-redos-budget:timeout-guard` | detector | The mini backtracker aborts the moment steps exceed the budget — the same watchdog a production engine needs, self-tested in the gate. |
| `fuzz-redos-budget:classify` | check | Gate check scans source regex literals for a quantifier inside a quantified group and rates each pattern dangerous or safe. |

### `fuzz-regex-features`

Regex Feature Fuzzer — v-flag set operations, Unicode property escapes, named groups, unbounded lookbehind, and sticky lastIndex payloads.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-regex-features:v-flag-sets` | corpus | Subtraction, intersection, and \q literal alternatives under v vs u. |
| `fuzz-regex-features:property-escapes` | corpus | \p{Script=…} and category escapes with u-flag candidates. |
| `fuzz-regex-features:named-groups` | corpus | Named groups, \k backrefs, and duplicate names across alternatives. |
| `fuzz-regex-features:variable-lookbehind` | corpus | Unbounded and quantified lookbehind plus sticky lastIndex pinning. |

### `fuzz-regex-traps`

Regex Trap Fuzzer — Catastrophic-backtracking sources, lookahead ladders, and alternation backreferences — assembled only, never executed on long inputs.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-regex-traps:nested-quantifiers` | corpus | (a+)+$-class patterns with capped short candidates. |
| `fuzz-regex-traps:lookahead-traps` | corpus | Chained (?=)/(?!) assertions with non-participating captures. |
| `fuzz-regex-traps:backreference-alternation` | corpus | \1 over (a\|b) and unmatched-group shapes that match empty. |
| `fuzz-regex-traps:input-length-guard` | generator | Every candidate is hard-capped at 24 characters so executing units stay inside the timeout. |

### `fuzz-string-lengths`

String Lengths Fuzzer — Empty/single/combining edges, surrogate halves, long astral strings, zero-width-only strings, and precomposed-vs-decomposed pairs.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-string-lengths:empty-and-single` | corpus | '' plus single chars versus base+mark pairs versus mark-only strings. |
| `fuzz-string-lengths:surrogate-edges` | corpus | Astral chars at edges, raw halves, and pairs broken by inserted characters. |
| `fuzz-string-lengths:long-strings` | corpus | Capped repetitions, zero-width-only strings, and ASCII bulk with astral stowaways. |
| `fuzz-string-lengths:precomposed-vs-decomposed` | corpus | Latin and Hangul pairs with raw/NFC/NFD equality verdicts and unit counts. |

### `fuzz-structure-deep`

Structure Depth Fuzzer — 300-deep nesting, sparse and punched holes, 5000-wide arrays, and mixed-index-key objects with computed enumeration verdicts.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-structure-deep:deep-nesting` | corpus | Object, array, and mixed chains nested 120-300 levels, built iteratively. |
| `fuzz-structure-deep:sparse-holes` | corpus | Never-assigned, delete-punched, and trailing holes with undefined equivalence. |
| `fuzz-structure-deep:wide-arrays` | corpus | 1000-5000-element arrays with uniform and mixed kinds including explicit undefined. |
| `fuzz-structure-deep:mixed-index-keys` | corpus | 0 vs '0' collisions, arguments-like non-arrays, and numeric-key enumeration order. |
| `fuzz-structure-deep:case-stats` | hook | Subscribes to fuzz:case and tallies fired/threw counts for this module's corpora into the store. |

### `fuzz-unicode-astral`

Unicode Astral Fuzzer — Astral-plane torture strings: ZWJ emoji families, skin-tone modifiers, flag pairs, CJK ext-B, and unpaired surrogates.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-unicode-astral:zwj-sequences` | corpus | Intact, tone-modified, broken, and reversed zero-width-joiner emoji families. |
| `fuzz-unicode-astral:skin-tones` | corpus | U+1F3FB..U+1F3FF modifiers on standalone bases and inside ZWJ chains. |
| `fuzz-unicode-astral:flag-pairs` | corpus | Whole flags, half flags, and invalid regional-indicator soups with stray modifiers. |
| `fuzz-unicode-astral:astral-cjk` | corpus | Plane-2 ideographs whose UTF-16 length doubles their code-point count. |
| `fuzz-unicode-astral:lone-surrogates` | corpus | Lone high/low surrogates and pair halves split by plain characters. |

### `fuzz-unicode-bidi`

Unicode Bidi Fuzzer — Bidi-override trojan sources, directional isolates, homoglyph identifier pairs, and mixed-digit-system numbers.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-unicode-bidi:rtl-override` | corpus | RLO/LRO + PDF wrapped payloads whose rendering disagrees with their bytes. |
| `fuzz-unicode-bidi:trojan-pairs` | corpus | Cyrillic/Greek homoglyph identifiers paired with their ASCII twins and flipped-literal trojans. |
| `fuzz-unicode-bidi:isolates` | corpus | Balanced, unclosed, and stray LRI/RLI/FSI/PDI sequences. |
| `fuzz-unicode-bidi:digit-mix` | corpus | One number assembled from Latin, Arabic-Indic, Persian, and fullwidth digits with bidi marks inside. |

### `fuzz-unicode-bom-nel`

BOM / NEL Fuzzer — BOM at every position, NEL/LS/PS separators, NUL bytes, and six-way line-ending mixes.

| feature | kind | what it does |
| --- | --- | --- |
| `fuzz-unicode-bom-nel:bom-positions` | corpus | U+FEFF prefix, infix, suffix, key, and stacked forms. |
| `fuzz-unicode-bom-nel:nel-ls-ps` | corpus | U+0085, U+2028, U+2029 as live separators inside strings and raw in JSON output. |
| `fuzz-unicode-bom-nel:nul-bytes` | corpus | Embedded U+0000 at anchors, between records, as keys, and as whole strings. |
| `fuzz-unicode-bom-nel:line-ending-mix` | corpus | CRLF, CR, LF, NEL, LS, and PS shuffled through one payload with a computed line count. |

## gate (24 modules, 96 features)

### `gate-bench-regression`

Bench Regression Gate — Reads the bench artifact and warns when the ported code runs slower than the original beyond the configured slowdown threshold.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-bench-regression:slowdown-warn` | check | Units whose ported runtime exceeds the slowdown threshold are warned with both measured numbers. |
| `gate-bench-regression:ratio-report` | check | Median, minimum, and maximum speedup ratios are reported for trend watching across runs. |
| `gate-bench-regression:missing-skip` | check | Without a bench artifact the check skips cleanly instead of guessing about performance. |
| `gate-bench-regression:threshold-config` | check | The slowdown threshold is configurable via gate.slowdownThreshold (default 1.15x). |

### `gate-budget-assert`

Budget Assert Gate — Asserts declared budgets (deps, modules, src-bytes, src-files) against measured actuals, fails with explicit overage messages, and trends growth against the previous gate report.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-budget-assert:budget-discovery` | policy | Merges raw config budgets over built-in defaults (deps 0 for the zero-dependency policy, modules, src-bytes, src-files). |
| `gate-budget-assert:evaluate` | check | Measures real numbers: runtime deps from package.json, module files, source bytes, and source files from the tree. |
| `gate-budget-assert:fail-clear` | check | Every overage reports name, actual, limit, and overrun percentage — never a bare boolean failure. |
| `gate-budget-assert:trend` | check | Parses the previous gate report summary for past actuals and reports per-budget growth since the last run. |

### `gate-coverage-proxy`

Coverage Proxy Gate — A proxy for test coverage: counts distinct recorded inputs per unit and warns when evidence is too thin to prove a port.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-coverage-proxy:distinct-input-count` | check | Recorded inputs per unit are structurally deduplicated, so repeated identical calls do not inflate coverage. |
| `gate-coverage-proxy:thin-evidence` | check | Units with fewer than the minimum distinct inputs are flagged as unproven (thin evidence). |
| `gate-coverage-proxy:per-unit-report` | check | Every unit is listed with its case count and distinct input count, thinnest first. |
| `gate-coverage-proxy:minimum-cases` | check | The distinct-input minimum is configurable (gate.minDistinctInputs, default 3). |

### `gate-dep-count`

Zero-Dependency Gate — Asserts the runtime dependency surface of package.json stays empty so the tool remains zero-dep, while allowing dev-only tooling.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-dep-count:zero-dep-assert` | check | The dependencies field must be absent or an empty object — any runtime dependency trips the gate. |
| `gate-dep-count:runtime-only-scope` | check | Only runtime-affecting fields are judged: dependencies plus optionalDependencies; peers are reported as informational. |
| `gate-dep-count:dev-allowance` | check | devDependencies are build-time tooling and are listed but never counted against the zero-dep assertion. |
| `gate-dep-count:lockfile-note` | check | Detects which lockfile pins the dev tooling tree and notes its absence as a warning. |

### `gate-doc-freshness`

Docs Freshness Gate — Counts the real module/feature inventory from source and checks every numeric claim in README, docs/FEATURES.md, and docs/QUICKSTART.md against it, plus a docs-older-than-code staleness flag.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-doc-freshness:features-doc` | check | docs/FEATURES.md headline and per-category counts are compared against the live module and feature inventory counted from src/modules. |
| `gate-doc-freshness:readme-counts` | check | The README badge and module/feature sentences are parsed and diffed against the same inventory — marketing numbers must match reality. |
| `gate-doc-freshness:drift` | check | Every mismatch is reported as claim vs actual with the document it lives in — regeneration commands are suggested per file. |
| `gate-doc-freshness:stale` | check | Documentation whose mtime predates the newest source file is flagged stale even when its numbers happen to match. |

### `gate-explicit-returns`

Explicit Returns Gate — Scans exported function declarations for missing return-type annotations and reports coverage against a configurable floor.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-explicit-returns:export-return-scan` | check | Parses every exported function declaration, matching parameter parens across multiple lines. |
| `gate-explicit-returns:missing-list` | check | Lists each exported function lacking a return type with its file and declaration line. |
| `gate-explicit-returns:heuristic-line-report` | check | Reports the declaration line number for every finding so a human can jump straight to it. |
| `gate-explicit-returns:budget-mode` | check | A configurable count of missing annotations is tolerated (default 0) before the gate fails. |

### `gate-exports-policy`

Exports Policy Gate — Audits package.json exports hygiene: types-first condition order, default-last, no unexplained deprecations, and deep-import wildcards flagged.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-exports-policy:types-first` | policy | Every export entry must list its "types" condition before import/require/default so TypeScript resolves declarations at all. |
| `gate-exports-policy:deep-imports` | policy | Wildcard subpaths ("./*", "./**") that expose the package internals are flagged — the public surface must be enumerated. |
| `gate-exports-policy:condition-order` | check | default must be last and import must precede require in dual-mode entries — object key order is resolution order. |
| `gate-exports-policy:deprecation` | check | Entries marked deprecated must carry a non-empty reason, and wildcards may never be deprecated silently. |

### `gate-exports-surface`

Exports Surface Gate — Compares named exports between each source file and its ported counterpart: removals fail, additions warn as an API surface change.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-exports-surface:named-export-diff` | check | Diffs the named export sets of every src/out pair in the port manifest. |
| `gate-exports-surface:added-warn` | check | Exports that only exist in the port are a deliberate surface change — reported as a warning with a minor-bump note. |
| `gate-exports-surface:removed-fail` | check | Exports present in the source but missing from the port fail the gate — consumers would break. |
| `gate-exports-surface:surface-baseline` | check | Every run records a machine-comparable inventory of exported functions, consts, and classes as the baseline record. |

### `gate-forbid-eval`

Forbid Eval Gate — Hard error on any dynamic code execution vector: direct eval, Function constructors, string-argument timers, and vm-context execution.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-forbid-eval:eval-scan` | check | Any direct eval invocation fails the gate immediately; there is no budget for it. |
| `gate-forbid-eval:function-ctor` | check | Building functions from strings at runtime is flagged as equivalent to eval. |
| `gate-forbid-eval:string-timeout` | check | Passing a string to a timer function compiles it as code — detected and blocked. |
| `gate-forbid-eval:vm-run` | check | Execution via the vm module contexts is flagged, and any vm import is noted for review. |

### `gate-format-check`

Format Check Gate — Enforces the deterministic formatting ruleset (LF-only, space-indented, trimmed lines, single final newline, bounded blank runs, no BOM) and proves the normalizer is idempotent.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-format-check:rules` | check | Six built-in rules — LF-only, no tabs, no trailing whitespace, single final newline, max two blank lines, no BOM — applied to every source file. |
| `gate-format-check:idempotency` | check | normalize(normalize(x)) === normalize(x) is asserted on the dirtiest file found (and a synthetic kitchen-sink sample), so formatting is a fixed point. |
| `gate-format-check:whitespace` | check | Tabs, trailing whitespace, and BOMs are reported with file:line precision for editor-config-free cleanup. |
| `gate-format-check:newlines` | check | CR/CRLF, missing and doubled final newlines, and 3+ blank-line runs are flagged per file. |

### `gate-git-clean`

Git Clean Gate — Runs git status --porcelain and warns (never fails) when the working tree is dirty or carries untracked files at gate time.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-git-clean:porcelain-run` | check | Spawns git status in porcelain format for machine-parseable, locale-independent output. |
| `gate-git-clean:dirty-warn` | check | A dirty tree produces a warning with the changed-file count, not a gate failure. |
| `gate-git-clean:untracked-count` | check | Untracked entries are counted and listed so forgotten files surface before a release. |
| `gate-git-clean:clean-pass` | check | An empty porcelain output passes cleanly, proving the gate ran against a committed state. |

### `gate-license-scan`

License Scan Gate — Verifies a LICENSE file exists, the package.json license field is an approved SPDX id, and no copy-pasted copyleft headers ride along in sources.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-license-scan:license-presence` | check | A LICENSE file at the project root must exist — absence fails the gate outright. |
| `gate-license-scan:spdx-check` | check | The package.json license field must be an approved permissive identifier (MIT, ISC, Apache-2.0, BSD family). |
| `gate-license-scan:header-audit` | check | Scans the leading comment lines of every source file for copy-pasted copyleft or unknown license headers. |
| `gate-license-scan:missing-fail` | check | A missing license file or unusable license field produces an explicit fail, never a silent pass. |

### `gate-marker-protocol`

Marker Protocol Gate — Re-parses every ported file for marker balance: orphan ends, unterminated begins, nested same-id blocks, and duplicated marker ids.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-marker-protocol:marker-balance` | check | Every begin marker must pair with exactly one end marker, verified with a nesting stack. |
| `gate-marker-protocol:dup-ids` | check | A marker id that opens two separate complete blocks in one file makes stripping ambiguous and is flagged. |
| `gate-marker-protocol:orphan-end` | check | End markers without a preceding begin are reported with their exact line number. |
| `gate-marker-protocol:crlf-aware` | check | Line matching tolerates carriage returns so Windows-authored ports audit identically. |

### `gate-napi-compat`

NAPI Compat Gate — Checks native addons for Node-API version compatibility: declared NAPI versions against the engines range, ABI coverage per Node major, and concrete remediation advice.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-napi-compat:version-scan` | check | Finds declared NAPI versions from binding.gyp NAPI_VERSION defines and package.json napi_versions (prebuild convention). |
| `gate-napi-compat:engines-map` | check | Maps the engines.node range onto the Node-API version matrix — every declared NAPI version must exist in every supported Node. |
| `gate-napi-compat:abi-table` | check | Cross-references NODE_MODULE_VERSION per supported Node major so ABI-locked binaries without N-API are visible. |
| `gate-napi-compat:advice` | check | Every finding ships a concrete fix: declare napi_versions, raise engines to >=12.22.0, or rebuild per ABI. |

### `gate-no-any`

No-Any Gate — Textual scan for the three escape hatches back to dynamic typing, enforced with a per-file budget and a project-wide zero target.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-no-any:any-budget` | check | Each file gets a configurable occurrence budget (default 0); files over budget fail the gate. |
| `gate-no-any:as-any-detect` | check | Detects casts that silently strip type checking, alongside colon-position and angle-bracket usage. |
| `gate-no-any:per-file-report` | check | Every offender is listed with file, kind, and the first offending line numbers. |
| `gate-no-any:zero-target` | check | Project-wide totals are tracked so the long-run target of zero usage is visible in every gate run. |

### `gate-node-api-allowlist`

Node API Allowlist Gate — Audits every builtin import site in the extension modules against the node API policy — node: prefix required, allowlist enforced, configurable denylist — and explains each violation with a concrete replacement.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-node-api-allowlist:allowlist` | policy | Built-in allowlist of every node builtin, narrowed by config nodeApi.allow/nodeApiAllowlist when present. |
| `gate-node-api-allowlist:deny` | policy | Config-driven denylist (nodeApiDenylist / nodeApi.deny) — defaults deny nothing because node:vm and node:inspector are used legitimately by sandbox and profiler modules. |
| `gate-node-api-allowlist:audit` | check | Full import-site audit with a per-API usage map — which file pulls which builtin, counted. |
| `gate-node-api-allowlist:explain` | check | Every denial carries a concrete replacement suggestion from the advice table, never a bare refusal. |

### `gate-node-deprecations`

Node Deprecations Gate — Static scan for deprecated Node APIs that will be removed in a future major: legacy url parsing, Buffer construction, fs.exists, and process internals.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-node-deprecations:url-parse` | check | Legacy url.parse usage is flagged with the WHATWG URL replacement suggested. |
| `gate-node-deprecations:new-buffer` | check | Buffer constructor calls are flagged in favor of Buffer.alloc and Buffer.from. |
| `gate-node-deprecations:fs-exists` | check | The callback-style fs.exists API is flagged while existsSync passes untouched. |
| `gate-node-deprecations:process-binding` | check | Internal process bindings and legacy underscore-prefixed helpers are surfaced for review. |

### `gate-secret-scan`

Secret Scan Gate — Pattern and entropy scan over sources and JSON for leaked credentials; findings are reported with location and kind only, never content.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-secret-scan:key-patterns` | check | Matches well-known access-key shapes from cloud providers embedded in code. |
| `gate-secret-scan:private-keys` | check | Detects PEM private key blocks by their armored header line. |
| `gate-secret-scan:github-tokens` | check | Detects classic and fine-grained GitHub token prefixes followed by random suffixes. |
| `gate-secret-scan:no-leak-printing` | check | Reports print file, line, kind, and length — the secret value itself is never reproduced in the gate report. |

### `gate-semver-surface`

Semver Surface Gate — Diffs the current exported API surface against the recorded snapshot: removals mean a major bump, additions a minor one.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-semver-surface:snapshot-baseline` | check | The full export list is stored as a JSON snapshot under the artifacts directory for run-over-run comparison. |
| `gate-semver-surface:drift-detect` | check | Compares the live surface against the snapshot and classifies every difference as added or removed. |
| `gate-semver-surface:baseline-create` | check | When no snapshot exists the current surface is written as the first baseline, reported as a pass with a note. |
| `gate-semver-surface:major-change-flag` | check | Removed exports are flagged as requiring a major version bump before the gate passes. |

### `gate-size-ratio`

Per-File Size Ratio Gate — Per-ported-file size budget: every output must stay within the 3x source plus 50KB slack rule, with offenders listed individually.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-size-ratio:per-file-ratio` | check | Each ported file is measured against its own source, not the aggregate, so one bloated file cannot hide in a healthy total. |
| `gate-size-ratio:three-x-rule` | check | Output bytes may be at most three times source bytes before slack applies. |
| `gate-size-ratio:slack-bytes` | check | A flat 50KB byte allowance (configurable via gate.sizeSlackBytes) absorbs fixed per-file overheads like headers and marker blocks. |
| `gate-size-ratio:offender-list` | check | Every violating file is listed with source bytes, output bytes, and the measured ratio. |

### `gate-test-runner`

Test Runner Gate — Runs the Node built-in test runner against the test directory and summarizes failures from its TAP output.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-test-runner:node-test-run` | check | Spawns node --test over the discovered test directory using the built-in runner, no test framework required. |
| `gate-test-runner:test-skip-clean` | check | When no test directory exists the check skips cleanly instead of failing on a missing layout. |
| `gate-test-runner:failure-excerpt` | check | Extracts failing test names from TAP output so the gate report is actionable without re-running locally. |
| `gate-test-runner:exit-code-gate` | check | The runner exit code is the gate verdict: zero passes, nonzero fails, timeout reported distinctly. |

### `gate-throw-audit`

Throw Audit Gate — Counts error-raising sites in ported files as a review obligation: every raise site should be backed by a recorded error case before swap-in.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-throw-audit:throw-sites` | check | Error construction sites in ported files are counted per file and in total. |
| `gate-throw-audit:assert-sites` | check | Assertion calls (excluding member calls like console.assert) are counted alongside throws. |
| `gate-throw-audit:review-obligation` | check | Findings are a review obligation, not a failure: each site needs a matching recorded error case. |
| `gate-throw-audit:density-warn` | check | Warns when any single ported file exceeds the sites-per-100-lines density budget (default 10). |

### `gate-tsconfig-matrix`

TSConfig Matrix Gate — Verifies the compiler option matrix: ES2020+ target, NodeNext/ESNext module resolution, and the explicit strict family flags.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-tsconfig-matrix:target-floor` | check | The emitted target must be ES2020 or newer (ESNext accepted) — modern syntax must not be down-leveled away. |
| `gate-tsconfig-matrix:module-mode` | check | The module setting must be NodeNext or ESNext so ESM output matches the package type. |
| `gate-tsconfig-matrix:strict-family` | check | alwaysStrict and noImplicitThis are verified even when strict:true is assumed to imply them. |
| `gate-tsconfig-matrix:catch-unknown` | check | useUnknownInCatchVariables must be on so caught errors are treated as unknown, not any-typed. |

### `gate-typecheck-strict`

Strict Typecheck Gate — Runs tsc --noEmit when a tsconfig.json exists and audits the strict-mode flag family directly in the config.

| feature | kind | what it does |
| --- | --- | --- |
| `gate-typecheck-strict:tsc-spawn` | check | Spawns npx --no-install tsc against the project tsconfig and gates on the exit code. |
| `gate-typecheck-strict:strict-flag-audit` | check | Verifies the strict trinity is enabled in compilerOptions, with implied flags folded in. |
| `gate-typecheck-strict:noemit-mode` | check | Typecheck runs with the no-emit flag so no build output is produced during gating. |
| `gate-typecheck-strict:timeout-skip` | check | A timed-out compiler run is reported as skip rather than fail so CI flakes stay visible but non-blocking. |

## bench (20 modules, 80 features)

### `bench-alloc-per-op`

Bench Allocation Per-Op — Reports a per-op allocation proxy (heapDelta / ops) for each implementation and flags allocation-heavy sides above 1KB per op.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-alloc-per-op:alloc-proxy` | utility | Divides each side heapDelta by the measured op count (samples x cases) to approximate allocation pressure per operation. |
| `bench-alloc-per-op:per-op-kb` | report | Renders the proxy in human-readable B/KB units per implementation in a markdown table. |
| `bench-alloc-per-op:flag-heavy` | detector | Implementation rows over 1KB/op get a WARN verdict and an explanatory bullet — a lead worth chasing with `ta bench-heap`. |
| `bench-alloc-per-op:caveat-honest` | report | States explicitly that retained-growth deltas under-approximate transient garbage and depend on GC timing. |

### `bench-bayesian-compare`

Bench Bayesian Compare — Bootstrap-resamples bench pass times with a seeded LCG to estimate the probability the ported side is faster and a 95% CI of the difference.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-bayesian-compare:bootstrap-resample` | utility | Re-samples both passMs arrays with replacement (default 10k iterations) and builds the per-pass mean-difference distribution. |
| `bench-bayesian-compare:prob-faster` | utility | Fraction of resamples where the original mean is slower than the ported mean, reported as a percentage. |
| `bench-bayesian-compare:ci95` | utility | Percentile 2.5/97.5 interval of the mean difference, converted to per-op microseconds using the bench case count. |
| `bench-bayesian-compare:seeded-lcg` | generator | Deterministic 1664525/1013904223 linear congruential generator makes every bootstrap reproducible via --seed. |

### `bench-chrome-trace`

Bench Chrome Trace — Converts bench.json pass timings into a Chrome DevTools importable trace-events file with one thread per implementation.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-chrome-trace:trace-events-format` | command | Writes { traceEvents: [...] } to .ta/trace.json — the JSON shape Chrome DevTools and Perfetto import. |
| `bench-chrome-trace:ph-x-events` | command | Each benchmark pass becomes a ph:"X" complete slice with cat:"benchmark", pid 1, and a per-implementation tid. |
| `bench-chrome-trace:microsecond-ts` | utility | ts and dur are emitted in microseconds (passMs x 1000) with a shared cumulative timeline per thread. |
| `bench-chrome-trace:devtools-importable` | command | Process/thread-name metadata plus displayTimeUnit make the file directly loadable via DevTools Performance "Load profile" or ui.perfetto.dev. |

### `bench-cpuprof-spawn`

Bench CPU Profile Spawn — Runs an entry file under `node --cpu-prof` and ranks the hottest functions by self time from the generated .cpuprofile.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-cpuprof-spawn:cpu-prof-spawn` | command | Spawns `node --cpu-prof --cpu-prof-dir .ta/prof --cpu-prof-name bench.cpuprofile <entry>` with a bench-derived timeout. |
| `bench-cpuprof-spawn:hitcount-rank` | utility | Ranks profile nodes by hitCount (the V8 sampling proxy for self time), normalized to a percentage of total hits. |
| `bench-cpuprof-spawn:top-self-time` | command | Prints the top 10 functions with hits, self%, and approximate self milliseconds derived from the sampling interval. |
| `bench-cpuprof-spawn:prof-parse` | utility | Parses the .cpuprofile JSON (nodes, startTime/endTime) directly from .ta/prof and persists a summary to bench-cpuprof.json. |

### `bench-gc-control`

Bench GC Control — Checks --expose-gc availability with a spawned self-test and documents how to run GC-controlled, more deterministic benchmarks.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-gc-control:expose-gc-verify` | detector | Reports whether global.gc exists in the current CLI process and in a spawned --expose-gc child. |
| `bench-gc-control:self-test-spawn` | command | Spawns `node --expose-gc -e` with an inline script that calls global.gc() twice and exits 3 when gc is missing. |
| `bench-gc-control:manual-gc-doc` | command | Prints the NODE_OPTIONS=--expose-gc invocation pattern needed for GC-controlled `ta bench` runs. |
| `bench-gc-control:determinism-note` | utility | Advises re-running the bench twice under GC control and comparing CV via bench-stats before trusting small deltas. |

### `bench-heap-summary`

Bench Heap Summary — Runs an entry under `node --heap-prof` and ranks allocation sites by selfSize with subtree (retained-approximation) totals.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-heap-summary:heap-prof-spawn` | command | Spawns `node --heap-prof --heap-prof-dir .ta/prof --heap-prof-name bench.heapprofile <entry>` with a bench-derived timeout. |
| `bench-heap-summary:selfsize-rank` | utility | Flattens the heapprofile tree and ranks the top 10 sites by selfSize with human-readable byte sizes. |
| `bench-heap-summary:retained-report` | report | Reports each top site subtree total (self + descendants) as an approximation of retained allocation weight. |
| `bench-heap-summary:prof-dir` | utility | All profiles live under .ta/prof (created on demand) next to the bench artifacts. |

### `bench-history-trend`

Bench History Trend — Appends every bench run to a history file and prints the speedup trend with arrows flagging improvements and regressions.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-history-trend:history-append` | hook | A bench:after handler appends {ts, speedup, perOpA, perOpB} to .ta/bench-history.json (capped at 500 entries). |
| `bench-history-trend:trend-arrows` | utility | Each run is compared to its predecessor: ↑ improvement (>+2%), ↓ regression (<-2%), → steady otherwise. |
| `bench-history-trend:regression-detect` | detector | Counts regressing runs and exits non-zero when the latest run regressed, for CI tripwires. |
| `bench-history-trend:history-print` | command | The bench-history command renders the full per-run table with timestamps, speedups, and per-op microseconds. |

### `bench-jit-warmup`

Bench JIT Warmup — Detects insufficient JIT warmup in bench runs by comparing first-pass vs median pass times and spotting tier-up signatures.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-jit-warmup:first-vs-median` | utility | Compares the first pass time against the median of all passes for each implementation. |
| `bench-jit-warmup:warmup-factor` | detector | Reports first/median as a ratio and warns "insufficient warmup" when it exceeds 2x. |
| `bench-jit-warmup:tier-up-detect` | detector | Flags JIT tier-up signatures: 3+ monotonically decreasing opening passes, or first-third median >1.25x the last-third median. |
| `bench-jit-warmup:warmup-advice` | utility | Suggests a concrete --warmup value (ceil(warmup x factor)) whenever the current warmup looks insufficient. |

### `bench-latency-sla`

Bench Latency SLA — Enforces latency SLAs on the ported code (p95 <= 1.25x, p99 <= 1.5x the original) as both a report section and a gate check.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-latency-sla:sla-rows` | report | One row per percentile with SLA limit, original, ported, ratio, and pass/fail verdict rendered in the report. |
| `bench-latency-sla:p95-sla` | check | Ported p95 must stay within 1.25x the original p95; the gate-check twin enforces the same rule during `ta gate`. |
| `bench-latency-sla:p99-sla` | check | Ported p99 must stay within 1.5x the original p99 to absorb acceptable tail jitter while catching blowups. |
| `bench-latency-sla:verdict` | policy | PASS only when every SLA row passes; the reporter renders it bold and the gate check fails (warn severity) otherwise. |

### `bench-memory-ceiling`

Memory Ceiling — Guard check sampling live RSS against a configurable memory ceiling with a least-squares leak-slope fit, cross-checking the ported heapDelta from bench.json and persisting bench-memory-ceiling.json.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-memory-ceiling:rss` | check | Samples process.memoryUsage().rss 10 times across the check window; the last sample is the live figure judged against the ceiling. |
| `bench-memory-ceiling:ceiling` | policy | Ceiling bytes resolve from raw.bench.memoryCeilingMb (fallback raw.memoryCeilingMb) with a 512MB default; RSS above it fails the check at error severity. |
| `bench-memory-ceiling:leak-slope` | detector | Least-squares slope over the RSS samples; sustained growth beyond 256KB/sec trips the leak flag, with an explicit short-window caveat. |
| `bench-memory-ceiling:report` | report | Persists every RSS sample, the ceiling, the slope, and the ported heapDelta cross-check to .ta/bench-memory-ceiling.json. |

### `bench-memory-tracking`

Bench Memory Tracking — Persists heap-delta snapshots on every bench run and reports bytes-per-op estimates with honest GC caveats and leak suspicion.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-memory-tracking:heap-delta` | hook | A bench:after handler extracts heapDelta for both sides and writes bench-memory.json on every `ta bench` run. |
| `bench-memory-tracking:per-op-approx` | report | Divides each side heapDelta by the measured op count (samples x cases) to estimate bytes per operation. |
| `bench-memory-tracking:gc-caveat-note` | report | Every memory section states that retained-growth deltas and mid-pass GC make bytes/op an approximation, not an allocation count. |
| `bench-memory-tracking:leak-suspect` | detector | Flags the ported side when it retains >64MB or more than 3x the original heap delta (>1MB) — a suspect, not a proof. |

### `bench-opmix`

Bench Op Mix — Measures per-unit timing and combines weighted operation mixes into a single weighted throughput score from real recorded cases.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-opmix:weighted-mix` | utility | Combines per-unit per-op numbers using per-unit weights into weight-normalized per-op figures for both implementations. |
| `bench-opmix:throughput-score` | utility | Computes the weighted ops/sec score (sum weight/perOpB over sum weight) plus a weighted speedup for the ported side. |
| `bench-opmix:mix-file` | command | Reads .ta/opmix.json — an array of {unit, weight} entries — and validates/report missing units instead of guessing. |
| `bench-opmix:per-unit-weights` | command | Weights default to 1 when omitted, and each measured unit is persisted to .ta/bench-units/<unit>.json for later comparison. |

### `bench-outliers`

Bench Outliers — Flags z-score outliers (z>3) in bench pass times, recomputes trimmed means, and applies a grubbs-lite extreme-pass test.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-outliers:zscore-flag` | detector | Passes with \|z\| > 3 against the side mean/stddev are flagged with their index, time, and z value. |
| `bench-outliers:trimmed-mean` | utility | Recomputes the per-side mean over non-flagged passes and reports it against the raw mean. |
| `bench-outliers:grubbs-lite` | detector | Single most-extreme standardized deviation compared to a conservative log-adjusted critical value. |
| `bench-outliers:outlier-count` | utility | Per-side flagged-pass counts surfaced in the table output and persisted in bench-outliers.json. |

### `bench-percentiles`

Bench Percentiles — Report section rendering p50/p90/p95/p99/max latency percentiles of original vs ported with delta columns.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-percentiles:p50-p99` | report | Computes p50, p90, p95 and p99 per side from the raw passMs arrays in bench.json. |
| `bench-percentiles:delta-column` | report | Absolute (ms) and relative (%) delta columns comparing ported against original at every percentile. |
| `bench-percentiles:max-track` | report | Includes the worst-case max pass row and a plain-language verdict line on the p95 tail. |
| `bench-percentiles:percentile-table` | report | Renders the whole comparison as a markdown table inside the generated report. |

### `bench-regression-budget`

Bench Regression Budget — Compares the measured ported slowdown against a budget tolerance (default 1.15x, overridable via bench-budget.json) and renders a PASS/REGRESS verdict.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-regression-budget:budget-check` | policy | Reads bench.json, computes the ported/original per-op slowdown, and compares it against the configured budget every report run. |
| `bench-regression-budget:slowdown-tolerance` | policy | Default tolerance of 1.15x accepts the ported code being up to 15% slower per op before flagging. |
| `bench-regression-budget:verdict-render` | report | Renders a bold PASS or REGRESS verdict line with the measured slowdown and the budget numbers behind it. |
| `bench-regression-budget:budget-override` | policy | Creating .ta/bench-budget.json with {"slowdownTolerance": x} overrides the default; invalid values fall back with a source annotation. |

### `bench-startup-time`

Startup Time — Measures cold-start vs warm-start spawn cost of the project entry (or a bare interpreter probe) through real child processes, reporting the cold-start delta under a pinned environment, and persists a bench-startup.json summary.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-startup-time:cold` | check | The first 3 child spawns are measured as the cold series (page-cache-cold) using process.execPath with node --check on the entry. |
| `bench-startup-time:warm` | check | Subsequent 8 spawns form the warm series; their mean and coefficient of variation quantify steady-state startup cost. |
| `bench-startup-time:delta` | utility | Delta = cold mean minus warm mean, reported in ms and percent; a negative delta is annotated as already-warm caches rather than hidden. |
| `bench-startup-time:env-pin` | policy | Probes run with NODE_ENV/TZ/LC_ALL pinned so ambient environment variance cannot pollute the warm series; pinned keys are reported. |

### `bench-statistics`

Bench Statistics — Computes mean/stddev/CV/MAD/IQR descriptive statistics over bench.json pass times and flags IQR outliers.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-statistics:mean-stddev` | utility | Arithmetic mean and sample standard deviation of per-pass times for both implementations, written to bench-stats.json. |
| `bench-statistics:cv-mad` | utility | Coefficient of variation (stddev/mean) and median absolute deviation as robust noise measures; CV>10% warns about run noise. |
| `bench-statistics:iqr-range` | utility | Inter-quartile range plus min/max of the pass distribution using linear-interpolated quartiles. |
| `bench-statistics:outliers-flag` | detector | Passes outside the 1.5x IQR fences are counted per side and surfaced as warnings in the bench-stats output. |

### `bench-table-render`

Bench Table Render — Renders the full benchmark comparison as an aligned markdown table with a speedup row and a provenance footer.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-table-render:markdown-table` | report | Full impl / per-op / p50 / p95 / heap comparison rendered as a markdown table in the generated report. |
| `bench-table-render:align-columns` | utility | Column widths are computed from header and cells; text columns pad right, numeric columns pad left for readable raw markdown. |
| `bench-table-render:speedup-row` | report | A dedicated line under the table reports the speedup (or slowdown) with both per-op figures in microseconds. |
| `bench-table-render:footer-note` | report | Footer states generation timestamp, unit, sample/warmup counts, and the artifact source for auditability. |

### `bench-tail-latency`

Tail Latency — Gate check over the deep tail of bench pass times: p99 and p999 quantiles per side, MAD spread, and extreme-fence spike flags with a 2x p999 budget against the original.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-tail-latency:p99` | check | Linear-interpolated 99th percentile of per-pass times computed for both the original and the ported side. |
| `bench-tail-latency:p999` | check | The 99.9th percentile per side; the check fails when the ported p999 exceeds 2x the original p999. |
| `bench-tail-latency:mad` | utility | Median absolute deviation per side — a robust spread measure that the reported spikes cannot inflate. |
| `bench-tail-latency:spike-flag` | detector | Passes beyond the 3x-IQR extreme fence are counted per side; a ported spike rate above 5% fails the check. |

### `bench-throughput`

Throughput — Turns recorded per-pass times into warmup-excluded items/sec throughput for both sides of the port, flags throughput collapse and noisy variance, and persists a bench-throughput.json summary.

| feature | kind | what it does |
| --- | --- | --- |
| `bench-throughput:items` | check | Computes items/sec as 1000 / steady-state mean pass time per side; one recorded pass counts as one item. |
| `bench-throughput:warmup` | utility | Slices the first config.bench.warmup passes off each side before averaging, so JIT warmup cannot masquerade as throughput. |
| `bench-throughput:variance` | detector | Coefficient of variation is computed per side; CV > 10% downgrades the check to warn and tells the user to raise samples or control GC. |
| `bench-throughput:report` | report | Writes .ta/bench-throughput.json with per-side items/sec, steady sample counts, CV, warmup exclusion, and the ported/original ratio. |

## port (24 modules, 96 features)

### `port-arity-check`

Arity Check — Enforces arity parity between the original and the port: per-function param counts matched by file stem, rest-vs-fixed divergence, and arguments-object usage, reported as findings plus a logged comparison table.

| feature | kind | what it does |
| --- | --- | --- |
| `port-arity-check:arity` | analyzer | Named functions and arrows are collected with a paren-depth param scanner; same-stem, same-name pairs with differing param counts produce an error finding on the port. |
| `port-arity-check:rest-vs-n` | detector | A rest parameter (...args) on one side against a fixed arity on the other is flagged as a warn finding — variadic call sites diverge silently otherwise. |
| `port-arity-check:arguments` | detector | Bodies containing the arguments object produce an info finding: the port must keep a function declaration (arrows do not bind arguments) or switch to a rest parameter. |
| `port-arity-check:report` | report | A side-by-side table (pair, fn, original arity, ported arity, verdict) is logged via the analyze logger, capped at 30 rows, plus the pair/mismatch totals. |

### `port-batch-planner`

Batch Planner — Registers the `ta plan` command: lists JS files by export count from analysis.json, extracts require/import edges, and writes a leaf-first topological port order to .ta/port-plan.json.

| feature | kind | what it does |
| --- | --- | --- |
| `port-batch-planner:topo-order` | command | Files are ordered so dependencies are ported before dependents, with import cycles detected and reported as a cycle list. |
| `port-batch-planner:leaf-first` | command | Among ready files the highest export count wins, so leaf files with the biggest public surface are ported first. |
| `port-batch-planner:import-edges` | command | require(...), import-from, and bare-import specifiers are resolved against the project file set (js/mjs/cjs + index files) to build the edge graph. |
| `port-batch-planner:plan-write` | command | The order, by-exports ranking, full edge list, and cycles are written to .ta/port-plan.json for review and CI. |

### `port-class-fields`

Class Fields — Normalizes class field semantics for the TS port: initialization order with constructor collisions, declare recommendations for assign-only fields, and useDefineForClassFields define-vs-set guidance in a reversible marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `port-class-fields:use-define` | policy | Emits the useDefineForClassFields: true policy line and flags extending classes whose fields would [[Define]] over inherited properties — the exact hazard define semantics introduces. |
| `port-class-fields:declare` | transform | Fields without initializers that are assigned in the constructor get an explicit declare name: <T> recommendation so the emitted TS performs no define and keeps the constructor assignment. |
| `port-class-fields:order` | detector | Field initializers are listed in textual order (the real execution order at construction) and constructor assignments are placed after them; field-vs-constructor collisions are named with the winning side. |
| `port-class-fields:semantics-note` | report | Every block carries the define-vs-set semantics note (ES2022 [[Define]] vs Babel loose [[Set]]) plus undeclared constructor assignments surfaced as declare candidates. |

### `port-conflict-merge`

Evidence Conflict Merge — Audits recorded evidence for per-unit contradictions (one input producing string, later number) and appends a warning marker block with conflicted units, case references, and unknown-fallback suggestions.

| feature | kind | what it does |
| --- | --- | --- |
| `port-conflict-merge:contradiction-detect` | detector | Cases are grouped by a stable input key; groups whose observed output kinds differ are contradictions, and units whose outputs drift across kinds are flagged too. |
| `port-conflict-merge:unknown-fallback` | transform | Every conflicted unit gets a suggested `type <Unit>Output = unknown` fallback comment instead of an unsafe narrow type. |
| `port-conflict-merge:unit-list` | transform | The marker block ends with the full list of conflicted units so downstream reviews can scan them at a glance. |
| `port-conflict-merge:case-refs` | report | Each contradiction lists the contributing case ids with the output kind they produced (up to six refs per group). |

### `port-decorator-strip`

Decorator Strip — Strips JS decorators to TS-safe post-declaration forms: class wrappers, method descriptor composition, and constructor-time field application, with a verbatim memo of every removed decorator for mechanical reversal.

| feature | kind | what it does |
| --- | --- | --- |
| `port-decorator-strip:parse` | detector | Line-scans for @name/@ns.name decorators on their own lines, folds multi-line argument lists by paren balancing, and classifies each target as class, method, or field. |
| `port-decorator-strip:strip` | transform | Emits the decorator-free TS-safe composition per hit: wrapper assignment for classes, Object.defineProperty descriptor composition for methods, constructor-time application for fields. |
| `port-decorator-strip:memo-comment` | transform | Every stripped decorator is memoized verbatim (text + 1-based line number) inside the marker block so the original usage stays auditable in the ported file. |
| `port-decorator-strip:reversible` | utility | The whole block lives in an engine-strippable marker, and the memo lines carry exactly what to re-insert and where — the strip is mechanically reversible. |

### `port-enum-candidates`

Enum Candidates — Detects per-unit sets of string/number literal outputs with at least three and at most twelve distinct values and suggests union literal types in a reversible marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `port-enum-candidates:literal-sets` | detector | Top-level string/number output literals are pooled per unit with occurrence counts, keyed by value so distinctness is exact. |
| `port-enum-candidates:union-emit` | transform | Qualifying units get a suggested `type <Unit>Literal = ...` union of literals (strings JSON-quoted, numbers raw), emitted as comments. |
| `port-enum-candidates:distinct-count` | detector | The distinct-value count is reported next to every candidate and each literal carries its occurrence count. |
| `port-enum-candidates:cap-12` | policy | Units with more than twelve distinct literals are rejected with a widening suggestion to the primitive base instead of a literal union. |

### `port-generic-hoist`

Generic Hoist — Hoists inferred generics to declarations: parameter positions whose recorded evidence spans multiple primitive kinds are lifted into shared type parameters with explicit constraints, rendered as commented generic declarations.

| feature | kind | what it does |
| --- | --- | --- |
| `port-generic-hoist:infer` | transform | Encoded evidence inputs (spread-style argument arrays) are sketched structurally per parameter index; codec-wrapped values count as opaque and are excluded from hoisting. |
| `port-generic-hoist:hoist` | transform | Parameter positions observing 2+ primitive kinds are hoisted to declaration-level type parameters; identical kind sets share a single T0/T1... parameter. |
| `port-generic-hoist:constraints` | policy | Every hoisted type parameter carries an explicit constraint rendered from the observed kind union, keeping it narrower than unknown and wider than any single primitive. |
| `port-generic-hoist:render` | generator | The final generic declarations (export function name<T0, T1>(p0: T0, ...): unknown) are rendered as commented lines inside the reversible marker block. |

### `port-generic-infer`

Generic Shape Inference — Detects array homogeneity, Map key/value types, Set element types, and fixed-length tuple patterns from decoded evidence, appending T[] / Map<K,V> / Set<E> suggestions in a marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `port-generic-infer:array-homog` | transform | Arrays whose elements share one base kind get an inferred element type in T[] notation; heterogeneous arrays are flagged to keep a widened union element type. |
| `port-generic-infer:map-kv-infer` | transform | Observed Map keys and values are pooled per unit and inferred into a Map<K, V> suggestion. |
| `port-generic-infer:set-elem-infer` | transform | Observed Set elements are pooled per unit and inferred into a Set<E> suggestion. |
| `port-generic-infer:tuple-check` | detector | Arrays of one fixed length (2..8) observed at least twice are checked for per-index kind stability and either suggested as [A, B] tuples or rejected. |

### `port-getter-emit`

Getter Emit — Emits getters/setters in the port: get/set detection in classes and object literals, return-type sketches, read-only and write-only notes, and enumerability annotations with explicit defineProperty forms.

| feature | kind | what it does |
| --- | --- | --- |
| `port-getter-emit:get` | transform | get name() accessors are detected in class bodies and object literals; each emits a commented TS declaration with the return type sketched from the first `return <literal>`. |
| `port-getter-emit:set` | transform | set name(v) accessors pair with their getters by name and context; unpaired getters emit a read-only note and write-only setters are flagged as reads-return-undefined. |
| `port-getter-emit:enumerable` | policy | Class accessors are annotated non-enumerable and object-literal accessors enumerable, with an explicit Object.defineProperty form pinning the flag so Object.keys/JSON.stringify behavior survives the port. |
| `port-getter-emit:annotations` | transform | Every accessor group gets a @property JSDoc annotation line documenting kind, context, and enumerability for downstream tooling. |

### `port-ignore-budget`

Ignore Budget — Scans the source for @ts-ignore, @ts-expect-error, and eslint-disable lines, counts them, verifies each has a paired reason comment, and appends a budget verdict marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `port-ignore-budget:ts-ignore-count` | detector | Every line containing a @ts-ignore directive is counted and attributed with its 1-based line number. |
| `port-ignore-budget:expect-error-count` | detector | @ts-expect-error directives are counted separately so stale expectations stay visible in the report. |
| `port-ignore-budget:reason-pairing` | check | Each suppression must have a `reason:` comment on the same line, the line before, or the line after; missing pairs are listed with line numbers. |
| `port-ignore-budget:budget-verdict` | policy | A total of more than three suppression lines marks the file as over budget; clean files get an explicit clean verdict. |

### `port-interface-emit`

Interface Sketch Emitter — Builds interface sketches (key: type maps) from decoded object outputs, deduplicates them by shape hash, and appends commented I<ShapeHash> interfaces in a reversible marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `port-interface-emit:shape-hash` | utility | A sorted key:type signature is hashed with fnv1a to identify each distinct output shape, merging same-shape groups regardless of provenance. |
| `port-interface-emit:iface-emit` | transform | Each shape is emitted as a commented TypeScript interface named I<ShapeHash> with observation counts and contributing units. |
| `port-interface-emit:key-type-map` | transform | Per-key types are inferred across every object sharing the shape (not per single object), so unions reflect all observed values. |
| `port-interface-emit:dedupe-shapes` | transform | Provisional shallow-kind groups that collapse to the same final key:type signature merge under one hash; non-identifier keys are JSON-quoted. |

### `port-jsdoc-extractor`

JSDoc Type-Tag Extractor — Extracts JSDoc @param/@returns type tags from the source and appends a per-symbol evidence summary block with line numbers and normalized TypeScript types.

| feature | kind | what it does |
| --- | --- | --- |
| `port-jsdoc-extractor:param-tags` | transform | Every @param {T} name tag inside a JSDoc block is captured with its declared type and optionality ([name] brackets). |
| `port-jsdoc-extractor:returns-tags` | transform | @returns/@return {T} tags are captured per documented symbol; brace-less occurrences are not guessed at and are ignored. |
| `port-jsdoc-extractor:typetags-normalize` | utility | Closure-style tags (String, Number, int, Array.<T>, Array, Object, Promise, any) are rewritten to TypeScript forms (string, number /* int */, T[], unknown[], Record<string, unknown>, unknown). |
| `port-jsdoc-extractor:lineno-report` | transform | Each summarized symbol carries the 1-based line number of its JSDoc block plus an exported flag detected from the following declaration line. |

### `port-marker-restorer`

Marker Restorer — Registers the `ta unmark` command that strips marker blocks via stripMarkerBlocks, writing a restored file that is byte-exact minus the removed marker blocks, with dry-run and single-marker modes.

| feature | kind | what it does |
| --- | --- | --- |
| `port-marker-restorer:strip-command` | command | `ta unmark --file <path>` removes all marker blocks from the file using the shared stripMarkerBlocks implementation and reports block/byte counts. |
| `port-marker-restorer:dry-run` | command | --dry-run prints the would-be block count and byte delta without writing; unbalanced marker ids are surfaced as warnings. |
| `port-marker-restorer:single-marker` | command | --marker <id> restricts stripping to one marker id with a lossless guard (refuses unless --force when other blocks precede the target); the whole-file wrapper id gets an explicit kill-switch warning. |
| `port-marker-restorer:crlf-restore` | command | Only whole marker blocks are removed; every byte outside them (CRLF line endings included) is written back exactly as read. |

### `port-marker-writer`

Marker Writer — Wraps the whole source in a single provenance marker block proving byte-exact containment via sha256, with CRLF-safe framing and a stable marker id.

| feature | kind | what it does |
| --- | --- | --- |
| `port-marker-writer:whole-wrap` | transform | The entire incoming source is placed inside one begin/end marker pair; nothing is edited or reformatted inside. |
| `port-marker-writer:containment-proof` | utility | A provenance line records the byte count and sha256 of the contained source so byte-exactness is independently verifiable after the port. |
| `port-marker-writer:crlf-safe` | transform | Marker framing newlines match the source (CRLF sources get CRLF marker lines); stripping stays CRLF-safe through the shared marker protocol. |
| `port-marker-writer:id-stable` | policy | The wrapper always uses the constant id port-marker-writer:wrapped and is skipped (not nested) when that id is already present. |

### `port-migration-modes`

Migration Modes — Registers the `ta modes` command: prints the three migration modes with their transform sets and recommended sequence, and writes .ta/migration-plan.json with per-file suggested modes from the size heuristic.

| feature | kind | what it does |
| --- | --- | --- |
| `port-migration-modes:mode-list` | command | types-only, skeleton, and full are printed with exactly which transforms each mode runs and when to prefer it. |
| `port-migration-modes:per-file-suggest` | command | Every JS file under the entry dir gets a suggested mode based on its byte size, written into the plan file list. |
| `port-migration-modes:size-heuristic` | command | Files under 2KB suggest full, under 8KB suggest skeleton, and larger files suggest types-only; thresholds are recorded in the plan. |
| `port-migration-modes:plan-write` | command | .ta/migration-plan.json is written with modes, the recommended sequence, per-mode file counts, and the per-file suggestions. |

### `port-module-shape`

Module Shape — Normalizes module shape for the port: ESM/CJS/dual/script detection, the named-export map synced against recorded evidence units, and per-shape interop guidance for consumers on the other module system.

| feature | kind | what it does |
| --- | --- | --- |
| `port-module-shape:shape-detect` | detector | Classifies the source as esm, cjs, dual (both surfaces present), or script using import/export, module.exports, and require patterns; dual shapes are called out as bundler-disputed. |
| `port-module-shape:exports-sync` | check | Cross-checks the detected named-export map against recorded evidence units: never-recorded exports (untested surface) and recorded-but-unexported units (stale evidence) are listed explicitly. |
| `port-module-shape:named-map` | transform | Builds the full named-export map from export {...} clauses (as-renames resolved), export const/let/var/function/class declarations, CJS module.exports object keys, and exports.name assignments. |
| `port-module-shape:interop` | policy | Emits per-shape interop guidance: ESM→CJS static-analysis constraints, CJS→ESM default-binding rules, dual-shape resolution steps, and script-shape freedom. |

### `port-nullability-infer`

Nullability Inference — Decodes recorded case values per unit, counts null/undefined occurrences, and appends a marker-block verdict table guiding where null checks and optional types are required.

| feature | kind | what it does |
| --- | --- | --- |
| `port-nullability-infer:null-detect` | detector | Any decoded null input or output marks the unit nullable; the exact null count is reported per unit. |
| `port-nullability-infer:undefined-detect` | detector | Decoded undefined values (including encoded undefined inputs) mark the unit undefined-able with per-unit counts. |
| `port-nullability-infer:verdict-table` | transform | Each unit gets one verdict — nullable, undefined-able, or strict — emitted as a markdown-style table inside the marker block. |
| `port-nullability-infer:case-counts` | transform | Every row carries the number of decoded values scanned and the number of recorded cases behind the verdict, so coverage is auditable. |

### `port-numeric-infer`

Numeric Inference — Classifies per-unit numeric evidence (integers, finiteness, NaN, bigints) from decoded cases and appends a marker-block report that suggests number /* int */ or guarded number types.

| feature | kind | what it does |
| --- | --- | --- |
| `port-numeric-infer:int-classify` | transform | A unit where every observed number passes Number.isInteger gets the number /* int */ suggestion with the exact integer ratio reported. |
| `port-numeric-infer:finite-audit` | transform | Number.isFinite is audited per number so Infinity / -Infinity occurrences downgrade the suggestion to a guarded number form. |
| `port-numeric-infer:nan-flag` | detector | A single NaN observation flips the suggested type to number with an explicit NaN-guard note instead of an int annotation. |
| `port-numeric-infer:bigint-note` | detector | bigint occurrences are counted separately and reported per unit so bigint vs number boundaries stay visible. |

### `port-recursive-infer`

Recursive Shape Inference — Detects self-referential object shapes in decoded evidence and appends recursive type suggestions (Tree-like children patterns) with depth-scan and cycle-guard statistics.

| feature | kind | what it does |
| --- | --- | --- |
| `port-recursive-infer:self-ref-detect` | detector | A nested object whose sorted key:kind signature matches any ancestor signature marks the unit self-referential. |
| `port-recursive-infer:recursion-emit` | transform | A suggested `type <Unit>Node = { ...; children: <Unit>Node[] }` is emitted with the referencing key typed recursively. |
| `port-recursive-infer:depth-scan` | utility | The walk descends at most 6 levels and reports the maximum depth and node count visited per unit. |
| `port-recursive-infer:cycle-guard` | utility | Object identity tracking prevents infinite loops on cyclic decoded values and repeated shared references. |

### `port-skeleton-emit`

Skeleton Emitter — Appends a marker block with a ported-file skeleton: commented stub signature lines for each detected exported function, with inferred param and return types rendered as JSDoc from recorded evidence.

| feature | kind | what it does |
| --- | --- | --- |
| `port-skeleton-emit:export-scan` | detector | export / export default / async / generator function declarations are detected by regex with their 1-based line numbers. |
| `port-skeleton-emit:signature-comments` | transform | Each export gets a commented `export function name(params): ret;` line — a signature comment, never executable code. |
| `port-skeleton-emit:jsdoc-emit` | transform | A `@param`/`@returns` JSDoc line accompanies every signature; spread-style evidence produces one @param per argument index. |
| `port-skeleton-emit:evidence-typed` | transform | Types come from the matching recorded unit via ctx.inferType over decoded cases; exports without evidence are typed unknown and marked as such. |

### `port-strictness-policy`

Strictness Policy — Appends a marker block declaring the strictness policy for the ported file: noImplicitAny implication notes, unknown-first guidance, null-check requirements recomputed from evidence, and strict-mode notes.

| feature | kind | what it does |
| --- | --- | --- |
| `port-strictness-policy:policy-declare` | policy | A three-part policy header (noImplicitAny, unknown-first, null guards) is declared per ported file inside a reversible marker block. |
| `port-strictness-policy:unknown-first` | policy | Guidance mandates unknown over any at function boundaries with guard-based narrowing and no evidence-value casts. |
| `port-strictness-policy:null-guard-note` | transform | Per-unit null/undefined occurrence ratios are recomputed from decoded evidence and drive explicit guard requirements per unit. |
| `port-strictness-policy:strict-notes` | policy | Files with no nullability evidence default to guarded boundaries, and strict-observed units are kept non-optional; strict-mode usage notes are appended. |

### `port-tuple-infer`

Tuple Inference — Finds arrays of consistent fixed length with per-index stable kinds across samples and appends tuple type suggestions with per-unit evidence counts.

| feature | kind | what it does |
| --- | --- | --- |
| `port-tuple-infer:fixed-length-detect` | detector | Arrays are grouped per unit by exact length; lengths 2..8 observed in at least two samples become tuple candidates. |
| `port-tuple-infer:per-index-kinds` | detector | For every candidate index, the observed element kinds are compared across all samples of that length. |
| `port-tuple-infer:tuple-emit` | transform | Stable candidates emit a [A, B] suggestion where each position is inferred from all elements observed at that index. |
| `port-tuple-infer:stability-check` | check | Any index with more than one observed kind marks the candidate unstable and it is rejected with the offending indices listed. |

### `port-type-infer-evidence`

Evidence Type Inference — Infers per-unit input and output types from decoded recorded evidence and appends real export-type aliases in a reversible marker block, deduplicated against existing declarations.

| feature | kind | what it does |
| --- | --- | --- |
| `port-type-infer-evidence:input-infer` | transform | Decoded case inputs per unit are run through ctx.inferType (maxUnionWidth 6) to produce the <Unit>Input alias. |
| `port-type-infer-evidence:output-infer` | transform | Decoded observed outputs per unit produce the <Unit>Output alias; units with no decoded outputs fall back to unknown. |
| `port-type-infer-evidence:decode-evidence` | transform | Cases are grouped per unit and decoded via createSerializer from codecs-core (the same lossless wire format used by record/replay). |
| `port-type-infer-evidence:dedupe-ids` | transform | Marker id port-type-infer plus a source-wide type-name check keeps emitted aliases from duplicating core port:types or hand-written types; name collisions get numeric suffixes. |

### `port-union-narrow`

Union Narrowing — Detects per-unit evidence unions wider than four kinds, reports per-kind sample counts, and suggests collapsed TypeScript forms under the cap-4 policy.

| feature | kind | what it does |
| --- | --- | --- |
| `port-union-narrow:width-analysis` | detector | Distinct kind counts are computed per unit and per role (input/output) from decoded evidence values. |
| `port-union-narrow:kind-counts` | transform | Every wide union lists its kinds with per-kind sample counts, sorted by frequency then name for determinism. |
| `port-union-narrow:collapse-suggest` | transform | A collapsed form keeps the four most frequent kinds and widens the remainder to unknown, emitted as a comment suggestion. |
| `port-union-narrow:cap-4` | policy | The cap-4 threshold gates all analysis: unions of four or fewer kinds are summarized as within-policy. |

## runtime (18 modules, 74 features)

### `runtime-browser-harness`

Browser Harness — Emits a browser harness page plus a Web-APIs-only module script that mirrors console into window.__taLog, with an optional documented Playwright driver.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-browser-harness:html-emit` | command | Writes .ta/browser-harness.html (plus the harness module) on every invocation, so the artifact is always current. |
| `runtime-browser-harness:module-script` | command | The page loads the harness as `<script type="module" src="./browser-harness.mjs">`, then the harness dynamically imports the entry module (default ./browser-harness-entry.mjs or --entry). |
| `runtime-browser-harness:console-capture` | command | log/info/debug/warn/error are mirrored into window.__taLog as {level, text, ts} with a performance.now() timestamp, plus a JSON dump via window.__taDump(). |
| `runtime-browser-harness:playwright-doc` | command | The emitted HTML embeds a ready-to-paste Playwright driver (goto → waitForFunction(__taDone) → evaluate(__taDump)) and the http-serving note; playwright stays an optional external tool. |

### `runtime-bun-adapter`

Bun Runtime Adapter — Registers the bun runtime adapter: caches a `bun --version` detection probe, runs files with `bun <file>`, reports the detected version, and skips cleanly when bun is absent.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-bun-adapter:bun-detect` | adapter | detect() spawns `bun --version` with a 3s timeout once, caching presence in a module-level probe so later calls are free. |
| `runtime-bun-adapter:bun-run` | adapter | runFile spawns `bun <file> [...args]` with merged env, resolved target, and a 30s default timeout kill. |
| `runtime-bun-adapter:version-report` | adapter | The detected bun version string is parsed from the probe output and exposed through the adapter's version() accessor. |
| `runtime-bun-adapter:absent-skip` | adapter | When the probe finds no bun, detect() returns false and runFile returns a synthetic skipped RunResult (code null, explanatory stderr) instead of throwing. |

### `runtime-container`

Container — Registers the container-style isolation runner descriptor: docker/podman detection, real --cpus/--memory-limited runs against a local node image, local env-scrubbed heap-capped emulation fallback, and a hard timeout kill.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-container:detect` | adapter | Detects docker or podman via version probes and recognizes an already-containerized host via /.dockerenv or /proc/self/cgroup markers (docker/containerd/kubepods/lxc/podman). |
| `runtime-container:isolation` | adapter | With a local node:20-alpine image it runs docker/podman --rm with cpu/memory limits; otherwise it emulates isolation: env scrubbed to a PATH/HOME/TMPDIR allowlist plus a 256MB heap cap, noted on stderr. |
| `runtime-container:cpus` | utility | Core count from node:os drives the --cpus limit (cores minus one for the supervisor) in container mode and is reported in the emulated-isolation note; the descriptor is stashed at registration. |
| `runtime-container:timeout` | adapter | Runs default to a 20s wall clock; expiry SIGKILLs the container/emulated child and reports timedOut with code null and the measured durationMs. |

### `runtime-crash-classifier`

Runtime Crash Classifier — Classifies run outcomes into crash classes — segfault, oom, timeout, uncaught, syntax, module, ok — from exit codes and stderr pattern/exit-code maps, reading a stderr file or .ta/matrix.json.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-crash-classifier:crash-classes` | utility | classifyCrash() names seven classes plus an honest unknown fallback, taking exit code, stderr text, and the timedOut flag as inputs. |
| `runtime-crash-classifier:pattern-map` | utility | An ordered stderr regex table: SIGSEGV text, heap/OOM/Killed text, timeout text, SyntaxError, MODULE_NOT_FOUND, and Uncaught/unhandled patterns. |
| `runtime-crash-classifier:exitcode-map` | utility | Signal-death exit codes map without stderr: 11/139 to segfault, 137 (SIGKILL/OOM killer) to oom, 143 (SIGTERM) to timeout; code 0 is ok. |
| `runtime-crash-classifier:classify-json` | command | The classify command emits per-run verdicts plus per-class counts to .ta/classify.json for reports and CI annotations. |

### `runtime-deno-adapter`

Deno Runtime Adapter — Registers the deno runtime adapter: caches a `deno --version` detection probe, runs files under a documented least-privilege permission set, and skips cleanly when deno is absent.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-deno-adapter:deno-detect` | adapter | detect() spawns `deno --version` with a 3s timeout once, caching presence (and the parsed version) in a module-level probe. |
| `runtime-deno-adapter:deno-run` | adapter | runFile spawns `deno run <flags> <file> [...args]` with merged env and a 60s default timeout kill (deno startup is slower than node/bun). |
| `runtime-deno-adapter:permission-flags` | adapter | Every run passes the documented default grant set --allow-read + --allow-env; net, write, run, ffi and hrtime stay denied by deno's sandbox. |
| `runtime-deno-adapter:absent-skip` | adapter | When no deno is on PATH, detect() returns false and runFile resolves a synthetic skipped RunResult (code null, explanatory stderr) instead of throwing. |

### `runtime-edge-constraints`

Edge Constraints Analyzer — Registers a project analyzer that warns on edge-forbidden node APIs — filesystem, network, child_process, process.env writes, and dynamic require — with file and line findings.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-edge-constraints:fs-forbid` | analyzer | Flags imports of node:fs / node:fs/promises (and bare 'fs') with a warn finding naming the filesystem dependency. |
| `runtime-edge-constraints:net-forbid` | analyzer | Flags imports of node:net, node:dgram, node:tls, node:dns, node:cluster — raw sockets and DNS are unavailable on edge runtimes. |
| `runtime-edge-constraints:spawn-forbid` | analyzer | Flags node:child_process imports plus bare spawn/exec/execFile/fork call sites (sync or async) — subprocesses cannot exist on edge. |
| `runtime-edge-constraints:env-write` | analyzer | Flags process.env assignments (including \|=, &&=, ??= compound forms) since edge runtimes freeze or omit the environment object. |
| `runtime-edge-constraints:dynamic-require` | analyzer | Flags require(non-literal) calls — edge runtimes have no CommonJS loader and cannot resolve computed specifiers. |
| `runtime-edge-constraints:findings-emit` | analyzer | All matches are emitted as Finding records (analyzer id, file, line, warn severity) consumed by `ta analyze` and the report pipeline. |

### `runtime-electron`

Electron — Registers the Electron main-process runner: local-install/override/PATH launcher detection, node-compatible runs via ELECTRON_RUN_AS_NODE, real main-process runs with --no-sandbox --enable-logging, and a hard timeout kill.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-electron:detect` | adapter | Detects Electron through three real probes: node_modules/electron/cli.js on disk, the ELECTRON_OVERRIDE_EXEC_PATH env var, and an electron binary on PATH (ENOENT-checked). |
| `runtime-electron:run-main` | adapter | Setting RunOpts.env.ELECTRON_MAIN=1 runs the file as the electron main process (GUI-capable, chromium runtime); the default mode runs it node-compatible via ELECTRON_RUN_AS_NODE=1 with no GUI. |
| `runtime-electron:flags` | adapter | Main-process runs carry --no-sandbox (headless CI containers) and --enable-logging (console routed to stderr); node-compatible runs carry none and accept node CLI semantics. |
| `runtime-electron:timeout` | adapter | Runs default to a 30s wall clock; expiry SIGKILLs the electron process, reports timedOut with code null, and appends a note that main scripts must call app.quit. |

### `runtime-exit-parity`

Exit Parity — Runs the original and ported files under the node runtime adapter and compares exit codes, normalized stdout, and stderr emptiness into a persisted parity verdict.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-exit-parity:code-parity` | command | Both files run under the registered node adapter (with a direct-spawn fallback) and their exit codes must match exactly, including null/killed cases. |
| `runtime-exit-parity:stdout-parity` | command | stdout is normalized (per-line trailing whitespace stripped, trailing blank lines dropped) before byte-accurate comparison so newline quirks never fake a divergence. |
| `runtime-exit-parity:stderr-parity` | command | Each side's stderr is reduced to its emptiness — warnings appearing on only one side count as a divergence, noise-free silence on both counts as parity. |
| `runtime-exit-parity:verdict-write` | command | The combined verdict (parity only when all three aspects match) plus per-side results is written to .ta/exit-parity.json and mirrored in the exit code of the command. |

### `runtime-matrix-runner`

Runtime Matrix Runner — Runs one file under every available registered runtime adapter (node, bun, deno, ...) and reports a per-runtime exit/duration/stdout-bytes/stderr-bytes table persisted to .ta/matrix.json.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-matrix-runner:multi-runtime` | command | Iterates every adapter in ctx.app.plugins.runtimes (self-id filtered), detect()s availability first, and runFile()s the target with a shared --timeout budget. |
| `runtime-matrix-runner:table-report` | command | Prints one row per runtime: exit (absent/killed/null/code), duration in ms, stdout bytes, and stderr bytes measured with Buffer.byteLength. |
| `runtime-matrix-runner:matrix-json` | command | Persists the full result set (exit codes, timings, byte counts, stderr text, stdout preview) to .ta/matrix.json for downstream classify/report steps. |
| `runtime-matrix-runner:absent-skip` | command | Adapters whose detect() returns false (or throws) become skipped rows instead of failures — a missing bun/deno never breaks the matrix run. |

### `runtime-node-spawn`

Node Runtime Spawn — Registers the baseline node runtime adapter: spawns process.execPath with the target file, merged env vars, a hard timeout kill, and performance.now()-based duration capture.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-node-spawn:node-spawn` | adapter | runFile resolves the target against the run cwd and spawns process.execPath with [file, ...args]. |
| `runtime-node-spawn:env-merge` | adapter | RunOpts.env is merged over process.env before the spawn, so injected vars (TA_* knobs, NODE_OPTIONS) reach the child while ambient ones survive. |
| `runtime-node-spawn:timeout-kill` | adapter | A missing timeoutMs defaults to 30s; on expiry the child is SIGKILLed and RunResult.timedOut is true with code null. |
| `runtime-node-spawn:duration-capture` | adapter | Every run reports durationMs taken from performance.now() around the child lifetime, feeding matrix/parity timing reports. |

### `runtime-remote-ssh`

SSH Remote — Registers the remote host runner descriptor: TA_SSH_TARGET resolution with strict validation, content-hash scp sync to /tmp/ta-remote, BatchMode ssh+node execution with remote env passing, and last-run collection into the extension store.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-remote-ssh:target` | adapter | TA_SSH_TARGET must match user@host[:port]; anything else yields an explicit exit-127 result naming the expected shape, keeping remote commands injection-safe. |
| `runtime-remote-ssh:sync-files` | adapter | The target file is scp-uploaded into /tmp/ta-remote/<sha256-12>/ keyed by content hash, so concurrent runs with different file contents never clobber each other. |
| `runtime-remote-ssh:exec` | adapter | Execution uses ssh with BatchMode=yes, ConnectTimeout, StrictHostKeyChecking=accept-new and runs `env K=V ... node <remotePath> args` with POSIX single-quoting for RunOpts.env and args. |
| `runtime-remote-ssh:collect` | adapter | Every run returns remote stdout/stderr/exit code plus durationMs, and a last-run record (target, remote path, digest, sync/exec timings) is stashed in the extension store. |

### `runtime-stderr-capture`

Stderr Capture — A stderr mixin for runtime adapters — captureStderr structures raw stderr into leveled lines with V8 stack detection — plus a stderr-diff command comparing two files’ stderr line-sets.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-stderr-capture:line-structure` | utility | Splits raw stderr into non-empty lines with trailing whitespace stripped, producing {level, text, stack} records any adapter can attach to its RunResult. |
| `runtime-stderr-capture:stack-detect` | utility | V8 stack frames ("    at fn (file:1:2)") are detected per line and flagged with stack: true so reports can separate traces from prose. |
| `runtime-stderr-capture:level-classify` | utility | Each line is classified error/warn/info: stack frames and error headers (Error, Uncaught, ERR_*) are errors; warning text and node deprecation lines are warn; the rest info. |
| `runtime-stderr-capture:set-diff` | command | The stderr-diff command runs both files under node, normalizes line texts (whitespace-collapsed), and reports the symmetric difference with per-level counts. |

### `runtime-stdout-stream`

Stdout Stream Counter — Spawns files with piped stdout and counts chunks and bytes with real backpressure (pause/resume at each 1 MiB boundary), reporting through the stdout-count command.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-stdout-stream:chunk-count` | utility | Counts every stdout data chunk the kernel hands the stream, plus the largest single chunk — the granularity the OS/Pipe actually delivers. |
| `runtime-stdout-stream:backpressure-pause` | utility | When cumulative stdout crosses each 1 MiB boundary, the stream is paused while a slow-consumer hold runs; each pause is counted. |
| `runtime-stdout-stream:resume-flow` | utility | After the 10ms hold (or on child exit), stdout.resume() restarts the flow so the remainder of the output still lands in the totals. |
| `runtime-stdout-stream:byte-total` | command | Sums chunk buffer lengths into an exact byte total (Buffer.length, not utf8 re-encoding) persisted with per-file stats to .ta/stdout-count.json. |

### `runtime-timeout-guard`

Timeout Guard — A wall-clock guard for promise-based execution: withTimeout races a labeled timeout, and the timeout-test command smoke-verifies in-process races and spawned kills end to end.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-timeout-guard:race-timeout` | utility | withTimeout races the guarded promise against a timer; the loser is not aborted but the awaiting caller is released with a TimeoutGuardError. |
| `runtime-timeout-guard:kill-verify` | command | Spawns `node -e` with a pending timer under a smaller budget and verifies the child was SIGKILLed: code null, timedOut true, shorter than the natural sleep. |
| `runtime-timeout-guard:label-report` | utility | Timeout errors carry the operation label and budget; the smoke run asserts both appear in the message so reports name the hung step. |
| `runtime-timeout-guard:duration-floor` | command | A control run without the guard must live at least the sleep duration, proving killed runs were cut short by the budget rather than fast paths. |

### `runtime-version-pin`

Runtime Version Pin — Enforces package.json engines pins: parses >= ranges with a minimal semver comparator, checks process.versions.node against a >=18.17 floor, and probes bun/deno versions when the engines field declares them.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-version-pin:engines-read` | command | Reads package.json from the project root and extracts the engines object (node/bun/deno fields) without guessing defaults beyond the documented node floor. |
| `runtime-version-pin:semver-gte` | utility | A minimal space-separated range parser: every >=X.Y.Z part raises the floor (max wins), and non->= comparators are reported as unsupported instead of mis-evaluated. |
| `runtime-version-pin:node-check` | command | Compares process.versions.node against the declared engines.node floor (default >=18.17) and returns exit code 1 when the current interpreter is blocked. |
| `runtime-version-pin:runtime-versions` | command | When engines declare bun or deno, the command probes `bun --version` / `deno --version` (3s budget, cached per process) and classifies each as compatible/blocked/absent. |

### `runtime-vm-sandbox`

VM Sandbox — Runs synchronous JS inside a hardened node:vm context — no require, no process, no timers — with an interrupt timeout and JSON-captured completion values.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-vm-sandbox:vm-context` | command | Compiles the file as a vm.Script (with its filename for stacks) and executes it in a fresh vm.createContext() realm instead of the host global. |
| `runtime-vm-sandbox:hardened-global` | command | The sandbox global is built from a whitelist of pure JS/Web globals plus a sink console; require, process, module, Buffer, fetch, and timers are never provided. |
| `runtime-vm-sandbox:interrupt-timeout` | command | runInContext is armed with the --timeout budget (default 1000ms); overrun throws "Script execution timed out." which is classified as timedOut in the report. |
| `runtime-vm-sandbox:result-capture` | command | The script completion value is described (type + JSON) alongside captured console lines and persisted to .ta/vm-run.json. |

### `runtime-wasm-edge`

WASM Edge — Registers the wasm-capable edge runtime simulation: 128MB-heap-constrained JS runs with pinned env, direct .wasm validation/instantiation/probing, and a registration-time instantiation benchmark stashed in the extension store.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-wasm-edge:detect` | adapter | detect() validates the hand-assembled 40-byte add module through the host WebAssembly — a real capability probe, not a version string. |
| `runtime-wasm-edge:constraints` | adapter | JS files run under --max-old-space-size=128 (worker-style heap ceiling) with NODE_ENV=production, TZ=UTC, TA_EDGE_SIM=wasm-edge pinned into the environment. |
| `runtime-wasm-edge:bench` | utility | At registration the adapter instantiates the probe module 20 times and stores mean/max instantiation cost in the extension store for downstream reports. |
| `runtime-wasm-edge:probe` | adapter | runFile on a .wasm path validates the bytes, instantiates the module, lists its exports on stdout, and calls add(2,3) when the export exists — exit 3 invalid, 4 instantiate failure. |

### `runtime-worker-threads`

Worker Threads Runner — Runs a JS file inside a worker_threads Worker with structured stdout capture via parentPort messages, a hard timeout terminate, and thread id reporting.

| feature | kind | what it does |
| --- | --- | --- |
| `runtime-worker-threads:worker-spawn` | command | Spawns the target inside a real Worker (eval-mode bootstrap that dynamically imports the file via pathToFileURL, carrying the path through workerData). |
| `runtime-worker-threads:structured-capture` | command | The worker-realm console is patched before the import, so log/info/warn/error arrive at the parent as {type, text} messages with arrival offsets. |
| `runtime-worker-threads:timeout-terminate` | command | A --timeout budget (default 5s) terminates the worker via worker.terminate(); the result reports timedOut true and a normalized null exit code. |
| `runtime-worker-threads:thread-id` | command | The worker's threadId is captured from the live Worker instance (it resets to -1 after exit) and cross-checked against the id echoed by the in-thread start message. |

## adapters (24 modules, 96 features)

### `adapter-ci-github`

GitHub Actions CI Adapter — Emits a GitHub Actions workflow running the ta record/replay/diff/gate skeleton on a Node 18-24 matrix with .ta/ artifact upload.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-ci-github:workflow-emit` | command | ta emit-ci-github writes .github/workflows/ta-verify.yml atomically, refusing to overwrite an existing workflow without --force (exit 2). |
| `adapter-ci-github:node-matrix` | command | The job runs fail-fast:false on a node matrix [18, 20, 22, 24] with npm dependency caching, so behavior is verified across the supported Node line. |
| `adapter-ci-github:gate-step` | command | The skeleton runs npx ta record → ta replay → ta diff → ta gate in order on every matrix leg after checkout and npm ci. |
| `adapter-ci-github:artifact-upload` | command | An if:always() actions/upload-artifact@v4 step uploads .ta/ per matrix leg as ta-artifacts-node-<version>, tolerating a missing directory with if-no-files-found: warn. |

### `adapter-ci-gitlab`

GitLab CI Adapter — Emits a .gitlab-ci.yml pipeline with record/verify/gate stages on a Node image, .ta/ artifacts with 1-week expiry, and a rules sketch.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-ci-gitlab:gitlab-emit` | command | ta emit-ci-gitlab writes .gitlab-ci.yml atomically, refusing to overwrite an existing pipeline without --force (exit 2). |
| `adapter-ci-gitlab:stage-define` | command | Defines the record → verify → gate stages with three jobs (ta-record, ta-verify, ta-gate) wired by needs so replay/diff consume recorded artifacts and the gate consumes both. |
| `adapter-ci-gitlab:artifact-expiry` | command | Every job declares .ta/ artifacts with expire_in: 1 week (the gate uploads with when: always so evidence survives failures). |
| `adapter-ci-gitlab:rules-sketch` | command | Each job carries rules running on merge_request_event pipelines and the default branch, ready to extend with tags/paths filters. |

### `adapter-ci-precommit`

Pre-commit Adapter — Emits a local-repo pre-commit config running `npx ta gate` on TS files, plus a husky-lite .husky/pre-commit alternative when no hooks dir exists.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-ci-precommit:precommit-emit` | command | ta emit-precommit writes .pre-commit-config.yaml atomically with a single local repo hook; refuses to overwrite an existing config without --force (exit 2). |
| `adapter-ci-precommit:ta-gate-hook` | command | The hook uses language: system with entry `npx ta gate`, files filter \\.(ts\|tsx\|mts\|cts\|jsx)$ and pass_filenames: false — the gate runs project-wide, only when TS-family files are staged, and nothing is ever installed by pre-commit. |
| `adapter-ci-precommit:husky-lite` | command | When the .husky directory is absent the command also writes .husky/pre-commit (`npx ta gate`, chmod 755) with the activation line git config core.hooksPath .husky; an existing .husky tree is never touched. |
| `adapter-ci-precommit:force-guard` | command | Both the YAML and the husky-lite script refuse overwrites without --force — the husky-lite skip degrades to a warn instead of failing the command. |

### `adapter-codespaces`

Codespaces Adapter — Emits a Codespaces-targeted devcontainer configuration (ta codespaces) under .devcontainer/codespaces/ with a post-create bootstrap script, pinned features, remote env, and the Codespaces-only onOpenCommand.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-codespaces:devcontainer-emit` | command | Writes .devcontainer/codespaces/devcontainer.json — a second selectable configuration distinct from the default devcontainer.json — on the javascript-node:22 image, skipped without --force. |
| `adapter-codespaces:post-create` | command | postCreateCommand runs .devcontainer/codespaces/on-create.sh (npm ci, .ta/ creation, tsc version probe), marked executable on emit. |
| `adapter-codespaces:features-pin` | command | Declares the ghcr.io/devcontainers/features/node:1 feature pinned to version 22 plus the git feature, and a remoteEnv TA_ARTIFACTS_DIR for the artifacts path. |
| `adapter-codespaces:on-open` | command | Uses the Codespaces-specific onOpenCommand to open REPORT.md and postStartCommand to regenerate the report on every codespace start, with an additional codespaces customization hinting the opened file. |

### `adapter-copilot`

Copilot Workspace Adapter — Emits the Copilot coding-agent workspace (ta copilot): instructions file, a custom ts-porter agent, and a reusable porting prompt, with an explicit telemetry note that nothing emitted enables telemetry.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-copilot:instructions` | command | .github/copilot-instructions.md pins the evidence-first rules: recorded cases are ground truth, zero divergences close a change, no any/@ts-ignore, markers and .ta/ artifacts untouched. |
| `adapter-copilot:custom-agent` | command | .github/agents/ts-porter.md declares the ts-porter agent (tools: terminal/edit/search) with the record → port → replay → diff → gate workflow. |
| `adapter-copilot:prompts` | command | .github/prompts/port-a-unit.md is a reusable prompt that ports one unit via recorded evidence and demands a green diff and gate before done. |
| `adapter-copilot:telemetry-note` | policy | The instructions carry an explicit telemetry note: no emitted file enables Copilot telemetry or data sharing; those are org/user settings, not workspace files. |

### `adapter-cursor`

Cursor Rules Adapter — Emits Cursor rule files (ta emit-cursor) with generator version stamps: an always-on divergence-triage policy gate and a project-map paths rule, refusing to clobber rules from other generators.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-cursor:rules-emit` | command | ta emit-cursor writes .cursor/rules/ta-divergence-triage.mdc and ta-project-map.mdc with proper mdc front matter (description, globs, alwaysApply). |
| `adapter-cursor:policy-gates` | policy | The always-on rule fixes the triage order for replay divergences: classify, shrink, re-run diff, and no any-cast/@ts-ignore shortcuts. |
| `adapter-cursor:paths-map` | policy | The TS-scoped rule pins the project map: sources, generated module index, .ta/ artifacts, REPORT.md and the repo-root command contract. |
| `adapter-cursor:version-stamp` | policy | Every emitted rule carries an x-ta-generated-by stamp; re-emits refresh own-stamped files but refuse (exit 2) to overwrite files stamped by a different generator unless --force. |

### `adapter-devcontainer`

Devcontainer Adapter — Emits a .devcontainer/devcontainer.json on the Node 22 javascript-node image with npm-install post-create and lint/TS extension recommendations.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-devcontainer:devcontainer-emit` | command | ta emit-devcontainer writes .devcontainer/devcontainer.json atomically, refusing to overwrite an existing definition without --force (exit 2). |
| `adapter-devcontainer:node-image` | command | Uses mcr.microsoft.com/devcontainers/javascript-node:22 as the base image, reinforced by the ghcr.io/devcontainers/features/node:1 feature pinned to version 22; forwardPorts stays empty (nothing to expose). |
| `adapter-devcontainer:postcreate-install` | command | postCreateCommand runs npm install so the container boots with dependencies (and the workspace TypeScript SDK) present. |
| `adapter-devcontainer:extensions-list` | command | customizations.vscode.extensions recommends dbaeumer.vscode-eslint and ms-vscode.vscode-typescript-next, with typescript.tsdk pre-set to node_modules/typescript/lib. |

### `adapter-devpod`

DevPod Adapter — Emits a DevPod workspace (ta devpod): a .devpod/devcontainer.json consumed via devpod up --devcontainer-path, plus provider, image and task notes so the pipeline runs identically on local Docker, ssh, or Kubernetes providers.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-devpod:workspace-emit` | command | Writes .devpod/devcontainer.json, a workspace-local devcontainer started with `devpod up . --devcontainer-path .devpod/devcontainer.json`, distinct from the default .devcontainer/ config. |
| `adapter-devpod:provider-notes` | command | .devpod/README.md pins the provider story: docker local by default, ssh/kubernetes via `devpod add provider`, same devcontainer across providers. |
| `adapter-devpod:image-pins` | command | The workspace image is pinned to docker.io/library/node:22-bookworm so gate/typecheck evidence is reproducible across machines. |
| `adapter-devpod:tasks` | command | postCreateCommand runs npm ci and creates .ta/, postStartCommand runs an npx tsc --version probe, and the README lists the pipeline tasks run from the workspace root. |

### `adapter-eslint-emit`

ESLint Emit Adapter — Emits a flat eslint.config.js with typescript-eslint recommended presets, ignore paths, and a documented (never auto-run) install line.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-eslint-emit:flat-config` | command | Emits the eslint.config.js flat-config format (export default tseslint.config(...)) with @eslint/js and typescript-eslint recommended presets stacked in order. |
| `adapter-eslint-emit:ignore-paths` | command | The ignores entry lists dist/**, .ta/**, and node_modules/** so build output and artifacts are never linted. |
| `adapter-eslint-emit:install-doc-comment` | command | The header comment documents the exact install line (npm i -D eslint @eslint/js typescript-eslint) — the command itself installs nothing and only writes the file. |
| `adapter-eslint-emit:force-guard` | command | Refuses to write when any eslint.config.js/.mjs/.cjs already exists (and warns about surviving siblings) unless --force is passed. |

### `adapter-express`

Express Adapter — Extracts an express route table (method, path, handler, file:line) and emits it as .ta/routes.json.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-express:route-extract` | analyzer | Scans code files for app\|router\|api\|server\|route\|r .get/.post/.put/.delete/.patch registrations with a literal path argument and collects them into route rows. |
| `adapter-express:method-map` | analyzer | Aggregates extracted routes into a byMethod count map (get/post/put/delete/patch) reported in findings and written into .ta/routes.json. |
| `adapter-express:handler-names` | analyzer | Captures the named handler identifier after the path argument, falling back to "anonymous" (surfaced as an extract-named-handlers finding). |
| `adapter-express:lineno-report` | command | Every route row carries a 1-based file:line computed from the match offset, so the table points at the exact registration site. ta emit-routes writes the full table. |

### `adapter-fastify`

Fastify Adapter — Detects fastify servers (dependency, imports, named instances), extracts instance route registrations, and flags plugin-style exports.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-fastify:fastify-detect` | detector | Detection combines the fastify dependency with import/require sites, warning when imports exist without a declared dependency. |
| `adapter-fastify:route-extract` | analyzer | Builds a dynamic receiver regex from detected instance names (const x = fastify()/Fastify() plus fastify/app/server defaults) and extracts .get/.post/.put/.delete/.patch/.all/.head/.opts registrations with literal paths. |
| `adapter-fastify:plugin-flag` | analyzer | Flags files that mix a fastify reference with fp(...) or default-export-function shapes as plugin modules — the suggested record/replay boundary. |
| `adapter-fastify:finding-emit` | analyzer | Emits structured findings (detect, dep-mismatch warn, route summary, plugin list) consumed by ta analyze and the report pipeline. |

### `adapter-git-hooks`

Git Hooks Adapter — Installs .githooks pre-commit (warn-only) and pre-push (strict) hooks calling `npx ta gate`, and points git core.hooksPath at them.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-git-hooks:hookspath-set` | command | After writing the hooks the command runs `git config core.hooksPath .githooks` through spawnAsync, degrading to a logged manual instruction when git fails or is absent. |
| `adapter-git-hooks:pre-commit-warn` | command | .githooks/pre-commit calls `npx ta gate \|\| echo … >&2` — the `\|\| true` semantics keep the exit status 0 so gate failures warn without blocking the commit. |
| `adapter-git-hooks:pre-push-strict` | command | .githooks/pre-push calls `npx ta gate` bare — the gate exit code propagates and a failing gate blocks the push. |
| `adapter-git-hooks:chmod-exec` | command | Both hook files are chmod 755 via fs promises chmod right after the atomic write, so git can execute them immediately. |

### `adapter-lint-staged`

Lint-staged Adapter — Emits .lintstagedrc.json mapping *.{js,ts} to `npx ta gate --json`, documenting argv chunking and pre-commit integration order.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-lint-staged:staged-emit` | command | ta emit-lint-staged writes .lintstagedrc.json atomically, refusing to overwrite an existing config without --force (exit 2). |
| `adapter-lint-staged:glob-map` | command | The single glob mapping "*.{js,ts}" covers staged JavaScript and TypeScript files (add jsx/tsx variants alongside when the port reaches them). |
| `adapter-lint-staged:gate-json-mode` | command | The mapped command runs `npx ta gate --json` so lint-staged gets structured gate results instead of table output. |
| `adapter-lint-staged:ordering-note` | command | On every emit the command logs the integration ordering with the pre-commit adapters (emit hooks first, then lint-staged) and the argv-limit chunking note for long command mappings. |

### `adapter-neovim`

Neovim Adapter — Emits a Neovim plugin (ta neovim): a job-based pipeline runner module, user commands, a :checkhealth ta health check, and an ftplugin that prefers the workspace TypeScript server.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-neovim:lua-plugin` | command | lua/ta/init.lua runs any pipeline command via jobstart({ "npx", "ta", ... }) from the editor, notifying exit codes through vim.notify. |
| `adapter-neovim:user-commands` | command | plugin/ta.lua registers :TATypecheck, :TAReplay, :TADiff and :TAReport, each delegating to the runner module. |
| `adapter-neovim:health-check` | command | lua/ta/health.lua powers :checkhealth ta: npx presence is required, and the .ta artifacts dir presence is reported as info. |
| `adapter-neovim:lsp-hints` | command | after/ftplugin/typescript.lua enables typescript-language-server only when the workspace node_modules TypeScript exists, hinting the workspace-first policy. |

### `adapter-nest`

NestJS Adapter — Detects NestJS via @Controller/@Injectable/@Module decorators, counts them per type, and sketches the DI graph from providers arrays.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-nest:nest-detect` | detector | Detection combines @nestjs/common\|core dependencies with decorator occurrences in TypeScript files (only .ts files are scanned). |
| `adapter-nest:decorator-count` | analyzer | Counts @Controller, @Injectable, and @Module occurrences per file and in total, and resolves the class names that carry them. |
| `adapter-nest:provider-scan` | analyzer | Extracts provider tokens from every providers: [...] array — plain identifiers and useClass/useExisting/useFactory objects alike — with per-module totals. |
| `adapter-nest:di-sketch` | analyzer | Cross-references declared @Injectable classes against referenced providers; injectables missing from every providers array are reported as a warn finding. |

### `adapter-package-managers`

Package Manager Adapter — Detects the package manager from lockfiles, flags CI install mismatches, and emits a canonical-commands doc for npm/pnpm/yarn/bun projects.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-package-managers:lockfile-detect` | detector | Recognizes package-lock.json, pnpm-lock.yaml, yarn.lock, and bun.lockb by file presence in the scanned project. |
| `adapter-package-managers:pm-identify` | detector | Resolves the canonical manager (pnpm/yarn/bun/npm, npm as fallback) with per-manager frozen install commands and audits CI YAML for mismatched install families with line numbers. |
| `adapter-package-managers:scripts-read` | analyzer | Reads package.json scripts and reports which canonical entry points (test/build) exist for the detected manager. |
| `adapter-package-managers:doc-emit` | command | ta emit-pm-doc writes .ta/pm.md with the detected manager, lockfile, and canonical install/test/build/lint/start lines; refuses overwrite without --force. |

### `adapter-react`

React Adapter — Detects React projects (dependency, JSX files, react imports) and emits tsconfig allowJs/jsx preserve notes.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-react:react-detect` | detector | Detection combines the react dependency (any dep section) with react import/require sites in scanned source files. |
| `adapter-react:jsx-count` | analyzer | Counts .jsx and .tsx files separately, and flags JSX presence without a declared react dependency as a warn finding. |
| `adapter-react:jsx-config-note` | analyzer | Findings prescribe compilerOptions.jsx "preserve" for JSX projects and allowJs while plain .jsx files remain. |
| `adapter-react:notes-emit` | command | ta emit-react-notes writes .ta/react.md with live detection stats, tsconfig notes, and a suggested port order; refuses overwrite without --force. |

### `adapter-svelte`

Svelte Adapter — Detects .svelte components, flags Svelte 5 runes usage, and warns when runes appear against a svelte <5 dependency.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-svelte:svelte-detect` | detector | Detection combines the svelte dependency (dep/dev/peer sections) with .svelte file presence, warning when components exist without a declared dependency. |
| `adapter-svelte:file-count` | analyzer | Counts every .svelte component file in the scanned project and reports the total in the detection finding. |
| `adapter-svelte:runes-hint` | analyzer | Scans components for $state/$derived/$derived.by/$effect/$props runes and hints at typed migration; a svelte <5 dependency with runes present is a warn. |
| `adapter-svelte:finding-emit` | analyzer | Emits structured findings (detect, dep-mismatch warn, runes hint) consumed by ta analyze and the report pipeline. |

### `adapter-tsconfig-merge`

TSConfig Merge Adapter — Emits a strict NodeNext tsconfig.ta.json fragment, merging only missing compilerOptions keys when a tsconfig.json already exists.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-tsconfig-merge:strict-emit` | command | The fragment carries the strict family: strict, alwaysStrict, noImplicitOverride, noUncheckedIndexedAccess, exactOptionalPropertyTypes, useUnknownInCatchVariables, noFallthroughCasesInSwitch. |
| `adapter-tsconfig-merge:nodenext-default` | command | module and moduleResolution default to NodeNext with target/lib ES2022 — the setting that matches NodeNext ESM packages. |
| `adapter-tsconfig-merge:merge-safe` | command | With --force and an existing tsconfig.json, existing compilerOptions keys are copied verbatim and only missing keys are filled from the recommended set; unknown user keys survive too. |
| `adapter-tsconfig-merge:force-guard` | command | Refuses to write when tsconfig.ta.json exists, and refuses to emit alongside an existing tsconfig.json, unless --force is passed (exit code 2). |

### `adapter-turbo`

Turborepo Adapter — Detects turbo.json, reads pipeline task dependsOn graphs (v1 pipeline / v2 tasks), and emits .ta/turbo-graph.json.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-turbo:turbo-detect` | detector | Detects turbo.json by file presence and reports the task inventory (with a warn when no readable pipeline/tasks container exists). |
| `adapter-turbo:task-graph` | command | Builds the graph as task nodes plus derived edges (from → dependsOn target) written into .ta/turbo-graph.json. |
| `adapter-turbo:dependson-read` | command | Extracts each task's dependsOn arrays (string or string-list form, ^-prefixed topological deps included) from both schema versions. |
| `adapter-turbo:graph-emit` | command | ta emit-turbo-graph writes the full graph with task/edge counts via atomic write; refuses overwrite without --force and exits 1 on a missing/unreadable turbo.json. |

### `adapter-vscode`

VSCode Workspace Adapter — Emits .vscode/settings.json (workspace TypeScript SDK, format-on-save, explicit auto-import policy) and extension recommendations.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-vscode:settings-emit` | command | ta emit-vscode writes .vscode/settings.json atomically, refusing to overwrite existing settings without --force (exit 2). |
| `adapter-vscode:tsdk-path` | command | typescript.tsdk points at node_modules/typescript/lib (with enablePromptUseWorkspaceTsdk) so the workspace TypeScript, not the bundled one, powers IntelliSense. |
| `adapter-vscode:format-on-save` | command | editor.formatOnSave is on and source.organizeImports runs as an explicit code action on save. |
| `adapter-vscode:ext-recommend` | command | .vscode/extensions.json recommends dbaeumer.vscode-eslint and ms-vscode.vscode-typescript-next for every contributor opening the workspace. |

### `adapter-vue`

Vue Adapter — Detects Vue single-file components and reports script lang="ts" coverage so the JS→TS port can target non-TS SFCs.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-vue:vue-detect` | detector | Detection combines the vue dependency (dep/dev/peer sections) with .vue file presence, warning when SFCs exist without a declared dependency. |
| `adapter-vue:sfc-count` | analyzer | Counts .vue single-file components and their <script> blocks across the scanned project, including template-only SFCs (reported separately). |
| `adapter-vue:lang-ts-ratio` | analyzer | Measures script lang="ts" coverage as tsBlocks/scriptBlocks with a warn severity while any SFC script block is still plain JS. |
| `adapter-vue:finding-emit` | analyzer | Emits structured findings (detect, dep-mismatch warn, coverage ratio, template-only note) consumed by ta analyze and the report pipeline. |

### `adapter-workspaces`

Workspace Adapter — Detects workspaces (package.json field or pnpm-workspace.yaml), lists globs, counts member packages at depth ≤ 3, and audits deeper nesting.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-workspaces:workspace-detect` | detector | Recognizes package.json workspaces (array or {packages}) and pnpm-workspace.yaml package entries, and flags nested packages with no declaration. |
| `adapter-workspaces:glob-list` | analyzer | Extracts and lists every workspace glob from whichever manifest declared it (both manifests are merged when both exist). |
| `adapter-workspaces:member-count` | analyzer | Counts nested package.json files within depth ≤ 3 directories and lists the member directories in the finding. |
| `adapter-workspaces:nesting-audit` | analyzer | Reports nested package.json files deeper than depth 3 as a warn finding — members outside the audit depth are easy to miss. |

### `adapter-zed`

Zed Adapter — Emits a Zed workspace (ta zed): assistant rules for the pipeline gates, task definitions that run the pipeline commands from the worktree root, and TypeScript format-on-save settings.

| feature | kind | what it does |
| --- | --- | --- |
| `adapter-zed:rules-emit` | command | Writes .zed/rules/ta-pipeline.md with the hard pipeline rules (zero divergences, green gate, protected markers); existing rules are skipped without --force. |
| `adapter-zed:tasks-emit` | command | .zed/tasks.json defines ta gate, ta replay and ta report tasks with cwd $ZED_WORKTREE_ROOT, reveal always, and concurrent runs disabled. |
| `adapter-zed:settings-emit` | command | .zed/settings.json turns TypeScript format-on-save on with organize-imports code actions and a 2-space tab size. |
| `adapter-zed:root-paths` | command | Every emit target is resolved against the project root, refused when it escapes the root, and the absolute path is printed in the log and --list table. |

## watch (20 modules, 89 features)

### `cache-content-store`

Content Store — A sha256-addressed content store under .ta with put/get/has, count+bytes stats, and LRU eviction at a byte budget, self-tested by `ta store-check`.

| feature | kind | what it does |
| --- | --- | --- |
| `cache-content-store:sha-addressed` | utility | put(key, text) writes the bytes to <dir>/store/<sha256-of-content> and returns that hash, so identical content is stored once. |
| `cache-content-store:put-get` | utility | get(key) returns the exact stored text or null, bumping LRU recency; has(key) checks key and backing file presence. |
| `cache-content-store:lru-evict` | utility | While total bytes exceed maxBytes the least-recently used keys are evicted (content file removed once the last key drops it); one entry is always kept. |
| `cache-content-store:stats` | utility | stats() reports {count, bytes} from the live key set and unique content sizes; flush()/init() persist and reload the index. |
| `cache-content-store:self-test` | command | `ta store-check` exercises budget overflow, eviction order driven by gets, stats, and a reload from index.json. |

### `cache-invalidate-graph`

Invalidation Graph — Exports DepGraph, an importer→imported edge graph whose dependentsOf BFS is cycle-safe and whose invalidate() cascades through every transitive dependent, proven by `ta graph-check`.

| feature | kind | what it does |
| --- | --- | --- |
| `cache-invalidate-graph:edges-add` | utility | addNode/addEdge(importer, imported) maintain a reverse edge index so dependents are one lookup away. |
| `cache-invalidate-graph:dependents-bfs` | utility | dependentsOf(node) walks importers transitively breadth-first, returning the full dependent set. |
| `cache-invalidate-graph:cycle-safe` | utility | A visited set makes traversal terminate on import cycles (x⇄y) while still reporting every distinct dependent. |
| `cache-invalidate-graph:cascade-verify` | command | `ta graph-check` invalidates the shared leaf of a diamond and asserts left, right, and app all flip invalid while the unrelated node stays valid. |
| `cache-invalidate-graph:change-hook` | hook | A watch:change handler invalidates the changed files in the shared store graph and journals the cascade size to .ta/invalidate-log.jsonl. |

### `cache-lru-memory`

In-Memory LRU — Exports a capacity-bounded LRU<K, V> Map cache whose get/put refresh recency while peek does not, verified on 1000 items by `ta lru-check`.

| feature | kind | what it does |
| --- | --- | --- |
| `cache-lru-memory:recency-update` | utility | get() and put() move a key to the most-recent position so the eviction candidate is always the least-recently used key. |
| `cache-lru-memory:capacity-evict` | utility | Inserting beyond capacity evicts the oldest entry immediately; the constructor rejects non-positive or non-integer capacities. |
| `cache-lru-memory:peek-nontouch` | utility | peek() returns the value without refreshing recency, so peeked keys remain eviction candidates. |
| `cache-lru-memory:order-verify` | command | `ta lru-check` inserts 1000 items and asserts the eviction sequence 0-499, then 999, then 998 matches the recorded recency exactly. |

### `cache-ttl`

TTL Cache — Exports TTLCache<K, V> with a default TTL plus per-entry overrides, lazy expiry on get, an explicit sweep(), and size accounting, self-tested by `ta ttl-check`.

| feature | kind | what it does |
| --- | --- | --- |
| `cache-ttl:per-entry-ttl` | utility | put(key, value, ttlMs?) overrides the constructor default per entry, so short-lived and long-lived keys coexist. |
| `cache-ttl:lazy-expiry` | utility | get() checks the deadline, deletes the entry on read, and returns undefined — no background timer is needed. |
| `cache-ttl:sweep-explicit` | utility | sweep() removes every expired entry immediately (including unread ones) and returns the removed count. |
| `cache-ttl:ttl-check` | command | `ta ttl-check` proves default vs per-entry TTLs, lazy deletion, sweep accounting, and final size with real short timeouts. |

### `fs-atomic-write`

Atomic Write — Exports atomicWriteFile (same-dir tmp with pid suffix, rename over target, cleanup on failure) and proves via a concurrent 1MB checksum loop that partial files are never observable.

| feature | kind | what it does |
| --- | --- | --- |
| `fs-atomic-write:tmp-rename` | utility | Data lands in a temp file in the target directory, then rename(2) swaps it in atomically — no fsync, by design. |
| `fs-atomic-write:pid-suffix` | utility | Temp names carry the .ta-tmp-<pid>-<ts>-<counter> prefix so concurrent processes never collide on the same temp path. |
| `fs-atomic-write:failure-cleanup` | utility | If the write or rename fails, the temp file is unlinked before the error re-throws; the check asserts no .ta-tmp-* survivors. |
| `fs-atomic-write:checksum-loop` | command | `ta atomic-check` rewrites a 1MB file 12 times while a reader loop checksums it: only the exact old or new hash is ever observed. |

### `fs-case-collision`

Case Collision Audit — Walks the project files into a lowercase map and reports paths that differ only by letter case as errors with a cross-platform warning, writing .ta/case-collisions.json.

| feature | kind | what it does |
| --- | --- | --- |
| `fs-case-collision:lowercase-map` | command | Every walked path is folded to lowercase and grouped, preserving the original spellings for comparison. |
| `fs-case-collision:collision-detect` | command | Any lowercase key holding two or more distinct original paths is an error finding: both files cannot coexist on case-insensitive filesystems. |
| `fs-case-collision:json-report` | command | The scan size, platform, and full collision list are written to .ta/case-collisions.json for CI; the command exits 1 when collisions exist. |
| `fs-case-collision:cross-platform-warn` | command | On case-sensitive platforms latent collisions get an explicit warning that macOS/Windows checkouts would clobber the files. |
| `fs-case-collision:torture-pairs` | corpus | A fuzz corpus of filename pairs that clash under case folding: plain, dotted, double-extension, and one-letter differences. |

### `fs-lockfile`

Lockfile — Exports acquireLock/releaseLock with O_EXCL creation, pid ownership, stale-lock breaking, and owner-only release, all exercised by `ta lock-check`.

| feature | kind | what it does |
| --- | --- | --- |
| `fs-lockfile:excl-create` | utility | The lock is created with the "wx" flag so two acquirers can never both succeed; a held lock returns null. |
| `fs-lockfile:pid-check` | utility | The lock file records {pid, ts} and every release verifies the recorded pid before removing anything. |
| `fs-lockfile:stale-break` | utility | A lock older than staleMs (default 30s) is unlinked and re-acquired, with the break reported on the handle. |
| `fs-lockfile:owner-only-release` | utility | releaseLock refuses foreign pids and leaves their lock file intact; releasing a missing lock is idempotent. |
| `fs-lockfile:lock-check` | command | `ta lock-check` walks acquire, held refusal, foreign-release refusal, re-acquire, and a forced stale scenario end to end. |

### `fs-readonly-guard`

Readonly Guard — Pre-flight writability probe that fs.access-checks the root, the .ta dir, and every port output directory, reporting unwritable paths with remediation hints and a nonzero exit before any write.

| feature | kind | what it does |
| --- | --- | --- |
| `fs-readonly-guard:access-probe` | command | Each candidate directory is probed with fs.access(dir, W_OK) after an existence/stat check, distinguishing missing from read-only. |
| `fs-readonly-guard:dir-list` | command | The probe covers the project root, the artifacts dir, and the dirname of every output file listed in .ta/port-manifest.json. |
| `fs-readonly-guard:remediation-hint` | command | Every unwritable path is reported with a concrete fix: mkdir -p for missing, chmod u+w (or the Windows ACL note) for read-only. |
| `fs-readonly-guard:preflight-exit` | command | Any not-ok directory makes the command exit 1 before the pipeline writes anything; a fully writable tree exits 0. |

### `fs-symlink-safety`

Symlink Safety Audit — Walks project symlinks and verifies via path.resolve containment that every target stays inside the root, reporting escapes as errors and broken links as warnings to .ta/symlink-audit.json.

| feature | kind | what it does |
| --- | --- | --- |
| `fs-symlink-safety:resolve-containment` | command | Each link target is resolved against the link directory and checked with path.relative: equal to root or strictly beneath it. |
| `fs-symlink-safety:escape-detect` | command | Links resolving outside the root (absolute targets, .. chains, home shorthands) are reported as error findings and fail the audit. |
| `fs-symlink-safety:broken-warn` | command | Inside-root links whose target no longer exists are reported as warnings, not errors. |
| `fs-symlink-safety:report-write` | command | The scanned count, escape list with resolved paths, and broken list are written to .ta/symlink-audit.json. |
| `fs-symlink-safety:escape-targets` | corpus | A fuzz corpus of symlink target strings — .. chains, absolute paths, empty, tilde, RTL-override names — with their computed escape verdicts. |

### `revert-git-checkpoint`

Git Checkpoint — The `ta checkpoint` command snapshots the tree with git add -A plus a checkpoint commit (hash recorded in .ta/checkpoint.json), skips cleanly outside a repo or on a clean tree, and rewinds via git reset --hard with --restore.

| feature | kind | what it does |
| --- | --- | --- |
| `revert-git-checkpoint:commit-checkpoint` | command | Runs git add -A . then git commit -m "ta: checkpoint" and records the resulting HEAD hash in .ta/checkpoint.json. |
| `revert-git-checkpoint:repo-detect` | command | git rev-parse --is-inside-work-tree gates everything: outside a repository the checkpoint is skipped with a note, not an error. |
| `revert-git-checkpoint:restore-hard` | command | --restore <hash> validates the hash shape (7-40 hex) and rewinds with git reset --hard, recording the action in checkpoint.json. |
| `revert-git-checkpoint:skip-clean` | command | When the tree is clean the commit is honestly skipped ("nothing to commit") and the current HEAD is recorded as the checkpoint. |

### `revert-marker-store`

Revert Journal — A port:after hook appends {ts, files, transforms} from .ta/port-manifest.json to a .ta/revert-log.json bounded at 100 entries, printed as a history table by `ta revert-log`.

| feature | kind | what it does |
| --- | --- | --- |
| `revert-marker-store:log-append` | hook | After every port, the hook reads .ta/port-manifest.json and appends its files and transforms to .ta/revert-log.json. |
| `revert-marker-store:bounded-100` | hook | The journal keeps only the newest 100 entries (oldest dropped first); --selftest appends 105 entries and asserts the cap and the survivor. |
| `revert-marker-store:history-table` | command | `ta revert-log` prints the last 20 ports newest-first with timestamp, file count, and transform count. |
| `revert-marker-store:entry-count` | command | The command reports the total journal size and exits 2 with a clear message when no port has been journaled yet. |

### `revert-undo-stack`

Undo Stack — The `ta undo` command pops the newest .ta/revert-log.json entry and deletes its generated out files (missing-tolerant), the `ta revert` equivalent for the last port; --list shows the stack.

| feature | kind | what it does |
| --- | --- | --- |
| `revert-undo-stack:pop-last` | command | The newest journal entry is removed from .ta/revert-log.json once its outputs are handled, leaving older ports undoable. |
| `revert-undo-stack:delete-outs` | command | Every out file recorded by the port entry is fs.rm-ed; the spent port-manifest.json is pruned so `ta revert` cannot replay a stale list. |
| `revert-undo-stack:list-stack` | command | --list prints the full undo stack with depth, timestamp, and file/transform counts, newest flagged as the next pop. |
| `revert-undo-stack:missing-tolerant` | command | Out files that are already gone are counted and warned about instead of failing the undo. |

### `watch-debounce`

Debounce Utility — Exports debounce(ms, fn) with trailing and leading modes plus cancel/flush/pendingCount, self-tested by the `ta debounce-check` command.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-debounce:trailing-fire` | utility | Default mode defers the call until ms of quiet have passed, always with the latest arguments. |
| `watch-debounce:leading-mode` | utility | opts.leading fires the first call immediately and lets the trailing edge close the burst after the cooldown. |
| `watch-debounce:cancel-flush` | utility | cancel() drops the pending invocation and re-arms the leading edge; flush() fires it immediately and reports whether one fired. |
| `watch-debounce:pending-count` | utility | pendingCount() reports 1 while an invocation is deferred, letting callers assert collapse behavior mid-burst. |
| `watch-debounce:fifty-collapse` | command | `ta debounce-check` fires 50 rapid synthetic calls and asserts exactly one trailing invocation plus leading/cancel/flush semantics. |

### `watch-dep-invalidate`

Dependency Invalidator — Builds the relative-import graph, maintains reverse dependent edges, and on watch:change computes the transitive invalidation batch under a hard budget, rendered in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-dep-invalidate:import-graph` | analyzer | Scans up to 2000 source files for import/export/require specifiers and resolves relative ones (with .ts/.tsx/.js/index candidates) into real edges. |
| `watch-dep-invalidate:reverse-edges` | analyzer | Stores dependents (who imports me) per file so the reporter can rank the most depended-on sources. |
| `watch-dep-invalidate:batch-closure` | hook | On watch:change the handler computes the transitive dependents of the changed set, stores it, and persists .ta/dep-invalidate.json for the next run. |
| `watch-dep-invalidate:budget` | policy | The closure is hard-capped at 512 files; overflow is reported instead of silently truncating. |

### `watch-fs-events`

FS Events Probe — Probes fs.watch with the recursive flag in a temp .ta dir, verifies a touch triggers an event with its kind reported, and falls back honestly to polling when the platform cannot provide events.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-fs-events:fs-watch-probe` | command | `ta events-check` creates a temp dir under .ta, writes a file, and verifies the watcher delivers at least one event for the touch. |
| `watch-fs-events:recursive-flag` | command | The watcher is requested with {recursive: true}; a construction error or 2s of silence is detected rather than assumed away. |
| `watch-fs-events:error-fallback` | command | On watcher construction error, watcher error event, or silence, the command reports "fallback to polling" honestly and verifies the change via stat polling. |
| `watch-fs-events:event-kind-report` | command | Observed events are aggregated by kind (rename/change counts) and reported verbatim in the summary table. |
| `watch-fs-events:filename-torture` | corpus | A fuzz corpus of watcher filenames with spaces, braces, unicode, dotless i, and astral chars plus rename/change kinds. |

### `watch-fs-poll`

FS Poll Watcher — Polling watcher that diffs an mtime+size snapshot per tick into a debounced batch callback, with a 3-tick self-test command and a watch:change event journal.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-fs-poll:poll-loop` | utility | start() runs interval-driven ticks that never overlap; stop() halts the timer and flushes any still-pending batch. |
| `watch-fs-poll:snapshot-diff` | utility | Each tick compares mtimeMs and size per file plus presence, reporting added, modified, and removed paths. |
| `watch-fs-poll:debounce-batch` | utility | Detected changes accumulate into a set and fire as one batch callback once the tree stays quiet for debounceMs. |
| `watch-fs-poll:self-test` | command | `ta poll-check` runs a 3-tick self-test in a temp .ta dir: create a file, verify the change event batch, stop the watcher. |
| `watch-fs-poll:event-journal` | hook | Every watch:change bus event is appended as JSONL to .ta/watch-events.jsonl with timestamp and file list. |

### `watch-glob-filter`

Glob Filter — A dependency-free glob mini-matcher for watch filters (**, *, ?, alternation, classes, extglob-lite groups, ! negation with last-match-wins), proven by a self-test gate check with a measured perf floor.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-glob-filter:match` | utility | compileGlob translates **, * and ? into slash-aware regex fragments and compiles each pattern into a reusable predicate. |
| `watch-glob-filter:negation` | utility | Leading ! patterns negate, and matchesFilter applies last-match-wins ordering with a default-include when only negations are given. |
| `watch-glob-filter:extglobs-lite` | utility | +(…), *(…) and ?(…) groups plus {a,b} alternation and [abc]/[!abc] classes are translated recursively, nested groups included. |
| `watch-glob-filter:perf-budget` | check | The self-test runs 10k pattern×path matches, asserts a 20 ops/ms floor (advisory warn below it), and reports the measured ops/ms in the details. |

### `watch-incremental`

Incremental Hash Cache — Maintains a .ta/cache.json path→sha256 snapshot of source files so re-runs print added/modified/removed lists and write .ta/incremental.json instead of redoing work.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-incremental:hash-cache` | command | Every source file under the entry root is hashed with sha256Hex into .ta/cache.json (path → sha256). |
| `watch-incremental:added-modified-removed` | command | Re-runs compare the fresh snapshot against the cached hashes and classify every path as added, modified, or removed. |
| `watch-incremental:json-report` | command | Each run writes .ta/incremental.json with the full lists, scan size, and duration for CI diffing. |
| `watch-incremental:re-run-cheap` | command | An unchanged tree reports zero changes with the measured re-run duration, proving only hashing was redone. |
| `watch-incremental:dirty-tracking` | hook | A watch:change hook accumulates the changed file list in the shared store and .ta/incremental-dirty.json for the next run. |

### `watch-snapshot-restore`

Snapshot Restore — Captures sha256-manifested snapshots of tracked sources and restores them with post-write hash verification and a journaled audit trail (ta restore --capture/--list/--verify/--id).

| feature | kind | what it does |
| --- | --- | --- |
| `watch-snapshot-restore:snapshot-capture` | command | `ta restore --capture [label]` copies up to 400 tracked source/config files into .ta/snapshots/&lt;ts&gt;-&lt;label&gt;/ with a sha256 + size manifest. |
| `watch-snapshot-restore:restore` | command | Default action restores the newest snapshot (or --id): files are copied back, directory tree recreated, and unreadable targets are reported. |
| `watch-snapshot-restore:verify` | check | Every restore re-hashes written files against the manifest, and `ta restore --verify` audits the working tree against a snapshot (exit 1 on drift). |
| `watch-snapshot-restore:journal` | command | Capture, restore and verify actions append timestamped JSONL records with file counts to .ta/restore-journal.jsonl for audit. |

### `watch-tree`

Recursive Watch Tree — Audits the project tree recursively (bounded walk with ignore rules and file classification) via a gate check, and debounce-batches watch:change events into a classified dirty set for later pipeline stages.

| feature | kind | what it does |
| --- | --- | --- |
| `watch-tree:recursive-walk` | check | Bounded breadth-first walk of the project root using readdir withFileTypes, capped at depth 12 and 5000 entries with an explicit truncation flag. |
| `watch-tree:ignore-rules` | policy | node_modules, .git, dist, build, coverage, .ta, .cache and out directories are skipped; the audit reports how many dirs the ignore set removed. |
| `watch-tree:classify` | analyzer | Every file is classified as source (ts/js family), config (json/yaml/toml), docs (md/txt) or other, and per-class counts land in the check details. |
| `watch-tree:debounce-batch` | hook | The watch:change handler collapses event bursts on a single 200ms trailing window (timer reset per event), classifies the batch, and persists it to the shared store and .ta/watch-tree-batch.json. |

## security (24 modules, 96 features)

### `concurrency-await-cycles`

Await Cycle Detector — AwaitGraph tracking wait-for edges and detecting cycles with a three-color DFS; await-check asserts a synthetic cycle is caught and an acyclic graph passes.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-await-cycles:dfs-three-colors` | utility | WHITE/GRAY/BLACK depth-first search: GRAY marks the live path, BLACK marks provably-finished nodes. |
| `concurrency-await-cycles:cycle-report` | utility | On detection, the exact node path is returned, closing on the node that closes the loop. |
| `concurrency-await-cycles:acyclic-pass` | command | Graphs without back edges return null — the diamond case await-check asserts stays clean. |
| `concurrency-await-cycles:synthetic-cycle` | command | await-check builds a -> b -> c -> a and requires the detector to report it, not just return a boolean. |

### `concurrency-mutex-file`

File Mutex — O_EXCL lockfile mutex with retry/backoff and guaranteed unlock, verified by mutex-check racing two lockers.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-mutex-file:excl-lock` | utility | lock() creates the lockfile with O_EXCL so the kernel admits exactly one locker; everyone else sees EEXIST. |
| `concurrency-mutex-file:retry-backoff` | utility | withRetry() retries the lock with linear backoff, then runs the payload under it, unlocking in a finally block. |
| `concurrency-mutex-file:fail-fast-second` | command | A second concurrent lock attempt returns false immediately — mutex-check asserts it stays under 500ms. |
| `concurrency-mutex-file:unlock-guarantee` | utility | unlock() is idempotent and removes the lockfile; mutex-check verifies the file is gone after the payload runs. |

### `concurrency-rate-limit`

Token Bucket Rate Limit — Token bucket with synchronous take, blocking take, and measured refill, verified by rate-check as a burst-then-throttle pattern with CI-generous tolerances.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-rate-limit:token-take` | utility | take(n) consumes n tokens instantly and returns false the moment the bucket is short — no waiting. |
| `concurrency-rate-limit:blocking-wait` | utility | takeBlocking(n) parks the caller in small steps until the refill has produced n tokens. |
| `concurrency-rate-limit:refill-rate` | utility | Continuous per-second refill credited against elapsed time and capped at capacity; rate-check measures it live. |
| `concurrency-rate-limit:burst-then-throttle` | command | rate-check drains capacity in one burst, proves the immediate next take is throttled, then confirms recovery. |

### `concurrency-semaphore`

Semaphore — Counting semaphore with async acquire, FIFO waiters, non-barging tryAcquire, and a sema-check command verifying order and the concurrency ceiling.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-semaphore:async-acquire` | utility | acquire() parks queued callers as promises when no permit is free and resumes them on release. |
| `concurrency-semaphore:fifo-waiters` | utility | release() grants the head waiter directly, so acquisition order equals queue order. |
| `concurrency-semaphore:try-acquire` | utility | tryAcquire() succeeds only when a permit is free and no one is queued — it never barges ahead of waiters. |
| `concurrency-semaphore:order-verify` | command | sema-check asserts the recorded acquisition order is exactly FIFO and concurrency never exceeds the permits. |

### `concurrency-timeout-bracket`

Timeout Bracket — withTimeout/bracket primitives that race deadlines against settle-first promises with guaranteed timer cleanup, verified by bracket-check with fast and slow tasks.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-timeout-bracket:settle-first` | utility | Promise and timer race; whichever settles first wins and the loser can never surface as an unhandled rejection. |
| `concurrency-timeout-bracket:cleanup-timer` | utility | The deadline timer is cleared on every exit path via finally, so no leaked timer keeps the process alive. |
| `concurrency-timeout-bracket:sync-wrap` | utility | bracket() accepts sync or async functions; a synchronous throw is captured as a rejection before the race. |
| `concurrency-timeout-bracket:slow-fail` | command | bracket-check asserts a 400ms task under an 80ms budget rejects at the deadline — measured, not assumed. |

### `concurrency-worker-pool`

Worker Pool — Pure-logic bounded-concurrency task pool (submit, in-flight counts, drain) with a pool-check command that verifies the in-flight ceiling holds.

| feature | kind | what it does |
| --- | --- | --- |
| `concurrency-worker-pool:queue-submit` | utility | submit() queues a promise-factory task and returns its result promise, starting immediately while a slot is free. |
| `concurrency-worker-pool:max-inflight` | command | The pool never runs more than N tasks at once; pool-check asserts the observed maximum against the limit. |
| `concurrency-worker-pool:drain-verify` | utility | drain() resolves only after the queue and in-flight counters both reach zero, which pool-check asserts. |
| `concurrency-worker-pool:inflight-count` | utility | Live inflight/queued accessors so callers can sample real concurrency, not estimate it. |

### `i18n-collation-probe`

Collation Probe — Collation torture corpus (de phonebook, sv accents-last, zh pinyin, es traditional) plus a gate check that compare() is identical across three collator instantiations and antisymmetric under swap.

| feature | kind | what it does |
| --- | --- | --- |
| `i18n-collation-probe:collator-stability` | check | compare() results must not depend on which collator instance evaluated them. |
| `i18n-collation-probe:three-instantiations` | check | Every comparison runs through three freshly constructed Intl.Collator objects per locale. |
| `i18n-collation-probe:locale-torture-set` | corpus | de, de-u-co-phonebook, sv, zh, es-u-co-trad, and en baseline collations. |
| `i18n-collation-probe:order-sensitive-payloads` | corpus | Word pairs whose order flips between collations, each carrying the documented flip. |

### `i18n-numberformat-probe`

Number Format Probe — Intl.NumberFormat edge-format corpus (arab digits, dot and lakh groupings, EUR narrow symbol) plus a gate check that repeated and cross-instance formatting is byte-identical.

| feature | kind | what it does |
| --- | --- | --- |
| `i18n-numberformat-probe:digit-sets` | corpus | ar-EG default and forced en-u-nu-arab arabic-indic digit coverage. |
| `i18n-numberformat-probe:grouping-styles` | corpus | German dot grouping, hi-IN lakh/crore grouping, and en-IN lakh grouping with latin digits. |
| `i18n-numberformat-probe:narrow-currency` | corpus | EUR formatted with currencyDisplay narrowSymbol in a German locale. |
| `i18n-numberformat-probe:output-determinism` | check | Same value formatted twice and through a second formatter instance must produce identical strings. |

### `i18n-plural-probe`

Plural Rules Probe — PluralRules cardinal corpus across six locales with zero/fractional/negative operands, plus a gate check that select() is stable and matches stable CLDR cardinal hints.

| feature | kind | what it does |
| --- | --- | --- |
| `i18n-plural-probe:cardinal-categories` | check | Verifies stable CLDR cardinal hints — one/two/few/many/other (plus ar zero) — against live select() output. |
| `i18n-plural-probe:six-locales` | corpus | en, ru, ar, pl, he, ja — covering every category split from none to six-way. |
| `i18n-plural-probe:fractional-negatives` | corpus | Operands include 0, 1.5, 2.5, -1, and -1.5 alongside plain cardinals. |
| `i18n-plural-probe:select-stability` | check | select() must return the same category on repeated calls and across fresh PluralRules instances. |

### `i18n-tzdata-probe`

TZ Data Probe — Corpus of Intl.DateTimeFormat payloads across twelve zones at DST boundaries, plus a gate check that the same instant formats identically on repeated and freshly constructed formatters.

| feature | kind | what it does |
| --- | --- | --- |
| `i18n-tzdata-probe:twelve-zones` | corpus | Representative zone set from America/New_York to Etc/GMT-14, including quarter-hour zones Kathmandu and Chatham. |
| `i18n-tzdata-probe:dst-instants` | corpus | Spring-forward, fall-back, and no-DST control instants, jittered ±90 minutes around each transition. |
| `i18n-tzdata-probe:formatter-stability` | check | One cached formatter formatting the same instant twice must produce byte-identical output. |
| `i18n-tzdata-probe:consistency-probe` | check | Cached formatter instances must agree with freshly constructed ones for the same zone and instant. |

### `security-env-allowlist`

Env Allowlist — Scrubs the environment for subprocess spawns: a small allowlist (PATH, locale, NODE_ENV, npm registry), a deny family for secret-shaped and provider-prefixed names, and an audit that records names but never values.

| feature | kind | what it does |
| --- | --- | --- |
| `security-env-allowlist:allowlist` | policy | PATH/HOME/LANG/LC_ALL/TZ/TMPDIR/SHELL/USER/CI/NODE_ENV/npm_config_registry plus LC_* prefixes survive the scrub; everything not on the list defaults to dropped. |
| `security-env-allowlist:deny` | policy | Names matching the secret shape (secret/token/password/credential/auth/api key) or provider prefixes (AWS_, GITHUB_, NPM_, SSH_, …) are always refused, allowlist or not. |
| `security-env-allowlist:scrub` | utility | scrubEnv(env) returns { safe, dropped, kept } — a ready-to-spawn env record plus the audit lists; the gate check proves it on a synthetic env with six planted secrets. |
| `security-env-allowlist:audit` | check | Every verdict is recorded by name only — values never appear in reports, including the live audit of the current process env. |

### `security-eval-quarantine`

Eval Quarantine — Quarantines dynamic code execution sites (eval calls, Function constructors) as gate warnings with file:line details, and lists them with two-line context via ta eval-list.

| feature | kind | what it does |
| --- | --- | --- |
| `security-eval-quarantine:eval-sites` | detector | Detects direct eval call sites in first-party sources with file:line precision. |
| `security-eval-quarantine:function-ctor` | detector | Detects Function-constructor usage — equivalent code-injection power to eval. |
| `security-eval-quarantine:context-print` | command | ta eval-list prints each site with the site line plus the following line, capped to a safe display width. |
| `security-eval-quarantine:quarantine-note` | policy | Warn-severity sites carry an explicit quarantine note routing review to ta eval-list instead of hard-failing the gate. |

### `security-header-inject`

Header Injection — Guards outbound headers against CRLF response splitting: names must be RFC tokens, values reject CR/LF, control chars, DEL and percent-encoded CRLF smuggling, and sources are scanned for header writes with newline-bearing literals.

| feature | kind | what it does |
| --- | --- | --- |
| `security-header-inject:crlf-guard` | detector | validateHeader rejects raw CR/LF in header values — the response-splitting primitive — plus other C0 control characters and DEL (U+007F). |
| `security-header-inject:name-grammar` | policy | Header names must match the RFC token character set with a 128-char bound; values are bounded at 8192 chars. |
| `security-header-inject:encoded-smuggling` | detector | Percent-encoded %0d/%0a sequences (decoded or raw) in header values are refused before they can be re-decoded into a split by a downstream layer. |
| `security-header-inject:source-audit` | check | The gate check scans up to 200 source files for setHeader/writeHead/append sites whose literal values contain \r, \n, %0d or %0a, and fails with file:line-style details. |

### `security-prototype-harden`

Prototype Pollution Hardening — Gate check that errors on prototype-pollution shapes in first-party sources: __proto__ assignments, empty-target Object.assign merges, and deep-merge sites fed by JSON.parse of untrusted text.

| feature | kind | what it does |
| --- | --- | --- |
| `security-prototype-harden:proto-assign-scan` | detector | Detects bracket and dot __proto__ assignment sites that walk the prototype chain. |
| `security-prototype-harden:merge-scan` | detector | Detects Object.assign onto a fresh literal and lodash-style deep-merge call sites in production sources. |
| `security-prototype-harden:jsonparse-sink` | detector | Escalates merge-shaped sites when an untrusted JSON.parse sits within four lines — the classic pollution recipe. |
| `security-prototype-harden:fileline-details` | check | Every finding carries an exact file:line location plus a remediation note in the gate report. |

### `security-sbom`

CycloneDX-lite SBOM — Emits a CycloneDX-lite SBOM (ta sbom) with the application component and runtime dependency refs from package.json; empty dependency lists are documented, never silently dropped.

| feature | kind | what it does |
| --- | --- | --- |
| `security-sbom:cdx-emit` | command | Writes .ta/sbom.cdx.json with bomFormat CycloneDX, specVersion 1.5, a UUID serial, and a generatedAt note. |
| `security-sbom:component-list` | command | Emits one application component carrying the package name as bom-ref. |
| `security-sbom:dep-refs` | command | Emits one pkg:npm dependency ref per runtime dependency; devDependencies are excluded by design. |
| `security-sbom:version-read` | utility | Reads name and version from package.json with an explicit placeholder fallback when absent. |

### `security-secret-redact`

Secret Redaction Gate — Pattern and entropy scan over sources and JSON for leaked credentials; findings report file, line, kind, and length only — matched content is never printed.

| feature | kind | what it does |
| --- | --- | --- |
| `security-secret-redact:token-patterns` | detector | Matches well-known provider key shapes (AWS access keys, GitHub tokens, armored private-key headers, bearer tokens). |
| `security-secret-redact:entropy-guard` | detector | Flags high-entropy string literals at or above 5.2 bits/char with at least three character classes, excluding URLs and digest strings. |
| `security-secret-redact:safe-printing` | policy | Report lines carry file, line, kind, and length only — the secret value itself is never reproduced in the gate report. |
| `security-secret-redact:kind-map` | policy | Maps every finding kind to a concrete remediation action so reports end in next steps, not raw matches. |

### `security-supply-chain`

Supply Chain Lockfile Gate — Hashes package-lock.json (sha256), baselines it on first run, and errors on any later drift; also counts lockfile entries against package.json dependencies.

| feature | kind | what it does |
| --- | --- | --- |
| `security-supply-chain:lock-hash` | detector | Computes the sha256 digest of package-lock.json on every gate run. |
| `security-supply-chain:baseline-create` | check | First run writes .ta/lockfile-baseline.json with the trusted digest and dependency counts. |
| `security-supply-chain:drift-error` | check | Any digest mismatch after baselining fails the gate with "lockfile changed since baseline". |
| `security-supply-chain:dep-count` | detector | Compares lockfile package entries against package.json dependencies and reports new/undeclared entries. |

### `security-symlink-escape`

Symlink Escape — Detects symlinks that resolve outside the project root: chains are followed hop-by-hop (bounded), final targets compared against the root realpath, and a gate check live-probes the detector and scans the project.

| feature | kind | what it does |
| --- | --- | --- |
| `security-symlink-escape:resolve` | utility | resolveLink follows up to 8 symlink hops, resolving each target against its own directory, then realpaths the final path if it exists. |
| `security-symlink-escape:outside-root` | detector | escapeVerdict compares the resolved chain target against the realpath of the root; equal-to-root or under-root is inside, everything else escapes. |
| `security-symlink-escape:refuse` | policy | The gate check refuses any project symlink resolving outside the root, listing link and final target so it can be re-pointed or deleted. |
| `security-symlink-escape:report` | check | Each run creates a real symlink tree under .ta-symlink-probe-* with an inside-link and an escaping ../.. link, proving detection before cleanup, and reports hop counts and scan caps. |

### `security-tar-safety`

Tar Safety — Guards tar-like member names against path traversal: names are lexically normalized (separators, dots, drive letters, control chars, encoded dots), escapes detected and refused with a reason, proven by a gate check.

| feature | kind | what it does |
| --- | --- | --- |
| `security-tar-safety:normalize` | utility | normalizeMemberName unifies backslash separators, collapses //, . and .. segments, and keeps leading dot-dots visible for detection. |
| `security-tar-safety:escape-detect` | detector | guardMember flags absolute paths, drive letters, UNC shares, control characters, percent-encoded dot-dots and windows device names with a concrete reason. |
| `security-tar-safety:refuse` | policy | Unsafe members are refused with their reason and never produce a target path — the verdict carries no extracted location to misuse. |
| `security-tar-safety:report` | check | The gate check runs a hostile+benign vector and prints per-name refuse/allow lines; any misjudgment fails the check. |

### `security-timing-safe`

Timing Safe — Timing-safe comparison helpers for secret-shaped data: equal-length values use crypto.timingSafeEqual, different lengths are sha256-padded first, and a gate check proves both on a vector suite with a timing smoke.

| feature | kind | what it does |
| --- | --- | --- |
| `security-timing-safe:compare` | utility | safeEqual compares UTF-8 content without byte short-circuiting: equal lengths go straight to crypto.timingSafeEqual, unequal lengths are hashed to fixed 32-byte digests first. |
| `security-timing-safe:constant-ish` | policy | Both branches take the same code path shape and fixed-size comparisons, so mismatch position cannot be inferred from control flow; length differences are normalized by the digest. |
| `security-timing-safe:leak-note` | policy | The check states the honest bound: content is compared length-obliviously, but the length itself is public by design — no claim of fully constant time. |
| `security-timing-safe:vector-tests` | check | A 10-case vector suite (prefix attacks, length games, unicode, hex digests) plus a 200-round 256KiB timing smoke with min/max/spread reported. |

### `security-zip-slip`

Zip Slip — Guards archive extraction against zip-slip: entry names are policy-checked (absolute paths, dot-dot, drive letters, encoded dots, trailing dots/spaces), targets are re-verified after joining the root, and every decision lands in the audit trail.

| feature | kind | what it does |
| --- | --- | --- |
| `security-zip-slip:entry-names` | detector | entryVerdict validates one archive entry name: control chars, drive letters, absolute paths, percent-encoded dot segments and windows trailing dot/space tricks are refused. |
| `security-zip-slip:escape-refuse` | policy | Lexical normalization rejects dot-dot segments that would escape the root, and a post-join containment re-check (path.relative) refuses any target that still lands outside. |
| `security-zip-slip:audit-trail` | utility | planExtraction returns one ALLOW/REFUSE audit line per entry so extraction decisions are reviewable after the fact. |
| `security-zip-slip:policy-proof` | check | A gate check runs 9 hostile + 6 benign entries through the planner and fails if any hostile entry gets a target or any benign entry is refused. |

### `unicode-confusables`

Unicode Confusables — Flags identifier declarations that are confusable twins within one file (rn/m, l/I/1, O/0, Cyrillic lookalikes) and generates labeled confusable payloads for fuzzing.

| feature | kind | what it does |
| --- | --- | --- |
| `unicode-confusables:confusable-table` | detector | Character-level twin table (rn/m, l/I/1, O/0, cyrillic е/e and а/a) driving the skeleton function. |
| `unicode-confusables:twin-identifiers` | detector | Flags two distinct declared identifiers in the same file that share a confusable skeleton. |
| `unicode-confusables:corpus-payloads` | corpus | Generates base/twin payload pairs labeled by substitution group with live skeleton-equality evidence. |
| `unicode-confusables:fileline-report` | check | Every twin finding carries the file and the declaration line of the second twin. |

### `unicode-normalize-audit`

Unicode Normalization Audit — Warns on identifier and string-literal tokens that mix NFC and NFD spellings of the same base letter — decomposed forms that survive a raw-vs-NFC comparison and contain combining marks.

| feature | kind | what it does |
| --- | --- | --- |
| `unicode-normalize-audit:mixed-forms-detect` | detector | Flags tokens whose raw bytes differ from their NFC normal form while combining marks are present. |
| `unicode-normalize-audit:combining-marks` | detector | Detection is scoped to combining diacriticals U+0300–U+036F and reports the first mark code point per finding. |
| `unicode-normalize-audit:normalize-compare` | utility | The comparison is normalize("NFC") versus raw bytes — the canonical equivalence oracle. |
| `unicode-normalize-audit:fileline-report` | check | Every warning carries an exact file:line location, token kind, mark code point, and token length. |

### `unicode-trojan-source`

Trojan Source Guard — Errors on any bidirectional control character (RLO/RLE, LRI/RLI/FSI/PDI) in source text — the trojan-source attack where rendering and logic disagree.

| feature | kind | what it does |
| --- | --- | --- |
| `unicode-trojan-source:bidi-controls` | detector | Detects RLO U+202E, RLE U+202B, and the U+2066–U+2069 isolate controls that reorder rendered text. |
| `unicode-trojan-source:any-occurrence-flag` | policy | Every single occurrence is flagged — including ones inside string literals, comments, and identifiers. |
| `unicode-trojan-source:conservative-scan` | policy | No attempt to classify "safe" positions: deciding a bidi control is safely placed is itself the vulnerability. |
| `unicode-trojan-source:fileline-details` | check | Each finding reports file:line plus the exact control code point for byte-level cleanup. |

## report (22 modules, 89 features)

### `ai-patch-apply`

AI Patch Applier — Applies AI-produced unified diffs to project files with strict hunk parsing, fuzz=0 exact context matching, and CRLF tolerance — no external patch binary.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-patch-apply:hunk-parse` | utility | Parses ---/+++ headers (a/ b/ prefixes and timestamps stripped), @@ -l,c +l,c @@ ranges (count defaults 1), context/plus/minus lines, and "\ No newline" markers; declared counts are verified against actual lines. |
| `ai-patch-apply:context-match` | utility | Fuzz is exactly 0: every context and deletion line must match the target byte-for-byte; the hunk may drift to the nearest matching position when earlier hunks shifted lines, otherwise the apply fails. |
| `ai-patch-apply:crlf-tolerant` | utility | Line comparison strips trailing \r and the rewritten file keeps the original dominant EOL (LF or CRLF), so patches authored on either ending apply to either file. |
| `ai-patch-apply:fail-clean` | command | Every failure mode (missing patch, malformed hunks, unknown target, context mismatch) returns a nonzero exit with a precise message naming the hunk number and the first missing line — never a partial write. |

### `ai-promptpack`

AI Prompt Pack — Generates the three-prompt LLM pack (record reader, port contract, verification loop) contextualized with live registry counts and current artifact state.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-promptpack:prompt-emit` | command | ta prompts writes the pack under .ta/prompts/ atomically (one file per prompt, UTF-8 with trailing newline). |
| `ai-promptpack:three-prompts` | generator | 01-record-summary.md (reading cases.jsonl: JSONL shape, $codec wrapping, error rows, sampling advice), 02-port-contract.md (byte-exact expectations, marker syntax, gate), 03-verification-loop.md (replay → diff → triage by reason string → fix). |
| `ai-promptpack:registry-contextual` | generator | Bodies embed live numbers: recorded case count, module/feature/codec counts, and current gate verdict + diff equal/divergent state read from .ta artifacts. |
| `ai-promptpack:json-or-md` | command | --format md writes three markdown files; --format json writes one .ta/prompts/pack.json bundle with {generatedAt, prompts:[{file,name,body}]}. |

### `ai-reviewer-rubric`

AI Reviewer Rubric — Generates the ten-criterion 0–5 scoring rubric for reviewing AI-ported TypeScript, with anchor descriptions and a 40/50 pass mark.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-reviewer-rubric:ten-criteria` | generator | The rubric covers exactly ten criteria: type coverage, any-count, marker integrity, case parity, size ratio, export parity, error parity, docs, tests, determinism — each with a concrete 0-anchor and 5-anchor description. |
| `ai-reviewer-rubric:scale-05` | generator | Every criterion is scored on an integer 0–5 scale rendered as a checklist in both the criteria table and the plain-text scoring sheet. |
| `ai-reviewer-rubric:passmark-40` | policy | The verdict line computes against a pass mark of 40/50 (80%), with three hard gates (marker integrity, case parity, error parity) that must each score at least 3 regardless of the total. |
| `ai-reviewer-rubric:template-emit` | command | ta rubric writes the ready-to-fill template to .ta/rubric.md atomically (criteria table, scoring sheet block, verdict rule). |

### `docs-quickstart-gen`

Quickstart Generator — Generates docs/QUICKSTART.md from the live registry: core command table, five-step proof loop, and always-accurate module/feature/category counts.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-quickstart-gen:live-counts` | generator | Module, feature, and category totals are read from ctx.app.registry at generation time, so the published numbers always match the running binary. |
| `docs-quickstart-gen:category-table` | generator | A per-category modules/features table (only non-empty categories) plus a bold total row rendered from registry.categories. |
| `docs-quickstart-gen:command-list` | generator | The core command table (18 entries, name + summary) is embedded in the module — stable like the CLI usage text — alongside module-provided command counts. |
| `docs-quickstart-gen:md-emit` | command | ta quickstart atomically writes docs/QUICKSTART.md (created on first run) including the five-step proof loop snippet and a generation timestamp. |

### `mcp-prompts`

MCP Prompts — Prints the MCP prompt library — port-a-unit, interpret-diff, green-the-gate — with argument specs and full embedded prompt bodies.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-prompts:three-prompts` | command | The library holds exactly three prompts, each with name, description, argument spec (name/description/required), and a complete text template — printable as a catalog table or JSON. |
| `mcp-prompts:port-a-unit-body` | generator | Full body: evidence-driven typing from cases.jsonl, reversible marker syntax (>>> / <<<), export-surface and error-identity preservation, no-any rule, and stop conditions. |
| `mcp-prompts:interpret-diff-body` | generator | Full body: the reason-string classification table (type mismatch, relEps drift, error identity, throw split, NaN/-0, shape drift, failed diff rule) with one-sentence-per-case output format and a re-verify command sequence. |
| `mcp-prompts:green-gate-body` | generator | Full body: per-check remediation (diff parity, typecheck strict, markers, size, exports, tests), record-is-ground-truth rule, one-fix-per-cycle discipline, and honest green reporting. |

### `mcp-resources`

MCP Resources — Prints the MCP resource catalog — ta:// artifact URIs plus per-category feature URIs — with descriptions, text/markdown mime types, and live artifact summaries.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-resources:uri-scheme` | command | Every resource is addressed under the ta:// scheme: ta://analysis, ta://cases/stats, ta://gate, ta://diff, and ta://features/{category} for each populated registry category. |
| `mcp-resources:resource-list` | command | ta mcp-resources prints one catalog row per resource (uri, name, mimeType, live state) as an aligned table — or a structured JSON array with descriptions under --json. |
| `mcp-resources:mimetype-map` | utility | All resources advertise mimeType text/markdown (human-readable evidence summaries), matching the MCP resource contract. |
| `mcp-resources:live-read` | command | Artifact-backed resources are read at print time: file/line stats from analysis.json, case/unit counts from cases.jsonl, gate verdict, and diff parity counts — "not yet recorded" when the artifact is absent. |

### `mcp-server-stdio`

MCP Stdio Server — Runs the engine as a Model Context Protocol server over stdio: JSON-RPC 2.0 framing, initialize handshake, the six ta_* tools, and ping — nothing else ever touches stdout.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-server-stdio:jsonrpc-stdio` | command | One JSON-RPC 2.0 frame per stdin line (node:readline interface, crlfDelay tolerant); every reply is a single-line JSON object on stdout, diagnostics go to stderr, and malformed lines are silently ignored. |
| `mcp-server-stdio:initialize-handshake` | command | initialize returns protocolVersion 2024-11-05, capabilities {tools:{}}, and serverInfo {name, version}; notifications/initialized is acknowledged with no response, exactly as the spec requires. |
| `mcp-server-stdio:tools-list` | command | tools/list responds with the six ta_* tool descriptors (name, description, inputSchema) built from the live registry by buildMcpTools. |
| `mcp-server-stdio:tools-call` | command | tools/call dispatches by name with validated arguments and returns {content:[{type:'text',text}], isError:false}; unknown tools answer -32602 and handler crashes answer -32603. |
| `mcp-server-stdio:ping-respond` | command | ping answers with an empty result object so clients can liveness-check the server; stdin close ends the process with exit code 0. |

### `mcp-tools-registry`

MCP Tools Registry — Builds the six MCP tool definitions with JSON-schema-ish inputs and live artifact-backed handlers, and prints the catalog via ta mcp-tools.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-tools-registry:tool-defs` | utility | buildMcpTools(app) returns six tool definitions — name, description, inputSchema, and an async handler that reads real .ta artifacts or the live registry at call time. |
| `mcp-tools-registry:schema-map` | utility | Every inputSchema is {type:'object', properties:{<name>:{type,description}}, required:[]} — booleans (verbose), strings (unit, status, category) — mirroring the MCP tool input contract. |
| `mcp-tools-registry:catalog-print` | command | ta mcp-tools renders the tool catalog as an aligned console table (tool / description / args) plus a pointer to `ta mcp` for serving them. |
| `mcp-tools-registry:six-tools` | utility | Exactly six tools: ta_doctor, ta_analyze, ta_record_summary, ta_diff_summary, ta_gate_summary, ta_feature_count — each returning plain-text structured content. |

### `metrics-bundle-hints`

Bundle Hints — Adds a bundle-hints section to the report: heavy builtin import adoption per module and a top-10 fan-in table of the most-imported local files.

| feature | kind | what it does |
| --- | --- | --- |
| `metrics-bundle-hints:heavy-imports` | report | Counts files and import sites pulling node:crypto and node:fs/promises (both node: prefixed and bare forms) across all scanned sources. |
| `metrics-bundle-hints:fanin-table` | report | Every resolved relative import increments the target file's fan-in; the markdown table ranks local files by how many other modules import them. |
| `metrics-bundle-hints:top10` | report | Only the ten most-imported files are listed (ties broken alphabetically) to keep the section focused on real coupling hotspots. |
| `metrics-bundle-hints:section-render` | report | Everything is computed lazily inside render() — register() stays cheap, no I/O happens until the report is actually generated, and an empty codebase renders a graceful note. |

### `metrics-complexity`

Complexity Metrics — Approximated cyclomatic complexity per TypeScript file from weighted branch keywords and brace nesting, with a top-15 table and a JSON artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `metrics-complexity:branch-count` | analyzer | Counts if/for-await/while/case/catch, &&, \|\|, and ternary ? occurrences in comment- and string-stripped source to approximate decision points per file. |
| `metrics-complexity:keyword-weights` | analyzer | Branch tokens carry weights (control-flow keywords 1, catch 2 because exceptional paths compound) and complexity = 1 + weighted branch score. |
| `metrics-complexity:nesting-depth` | analyzer | Max brace depth is tracked per file and shown alongside complexity so deep-but-flat and shallow-but-branchy files are distinguishable. |
| `metrics-complexity:top15-table` | command | The 15 most complex files are printed as an aligned console table and stored under `top` in .ta/complexity.json for trend tracking. |

### `metrics-import-graph`

Import Graph — Builds the relative import graph across TypeScript sources, detects cycles with Tarjan SCC, and reports them as member chains plus a JSON graph artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `metrics-import-graph:edge-extract` | analyzer | Edges come from `from './x.js'` (import and re-export), `require('./x')`, and dynamic `import('./x')` in comment-stripped source, resolved NodeNext (.js specifier to .ts file, index.ts for directories). |
| `metrics-import-graph:cycle-detect` | detector | Tarjan strongly-connected components (DFS) find every cyclic group, including self-imports; SCCs of size > 1 (or a self-edge) are reported as cycles. |
| `metrics-import-graph:dfs-report` | command | Each detected cycle is printed as a closed chain (a -> b -> c -> a) with its member count via the aligned console table. |
| `metrics-import-graph:json-write` | command | .ta/imports.json stores {nodes, edges, cycles, unresolved} — unresolvable relative specifiers are counted instead of crashing the graph build. |

### `metrics-loc`

LOC Metrics — Adds a lines-of-code table to the report: JS vs TS file counts and share, total lines, average density, and export surface from the analyze artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `metrics-loc:loc-table` | report | Renders a markdown table of language file counts with computed shares plus non-code assets as a separate row. |
| `metrics-loc:js-ts-split` | report | Typescript and javascript file counts (and their percentage of code files) come straight from analysis.files, showing migration progress at a glance. |
| `metrics-loc:lines-total` | report | Reports total lines, lines-per-file average, and the on-disk byte footprint in human units, bolded as the headline number. |
| `metrics-loc:missing-note` | report | When analysis.json is absent the section renders a single italic note telling the reader to run `ta analyze` instead of crashing the report. |

### `metrics-maintainability`

Maintainability Index — Composite 0-100 maintainability score per TypeScript file blending branch density, nesting depth, and comment coverage; worst files surface first.

| feature | kind | what it does |
| --- | --- | --- |
| `metrics-maintainability:composite-score` | analyzer | Each file gets a 0-100 score: 100 minus branch-density penalty (capped 55) minus nesting penalty above depth 3 (capped 20) plus a comment bonus (capped +20), clamped to [1,100]. |
| `metrics-maintainability:comment-density` | analyzer | Counts // line comments, block comments, and jsdoc continuation lines against code lines; density feeds the bonus and is stored per-file at 3-decimal precision. |
| `metrics-maintainability:worst-first` | command | The JSON artifact and the console table are sorted ascending by score, so the least maintainable files lead the list with their branches/nesting/comment columns. |
| `metrics-maintainability:json-write` | command | Writes .ta/maintainability.json with generatedAt, root, aggregate summary (median, mean, worst/best file, count below 60), and every per-file row. |

### `report-badge-svg`

Badge SVG — Emits a shields.io-style flat SVG status badge; with no arguments it renders the live module/feature registry counts.

| feature | kind | what it does |
| --- | --- | --- |
| `report-badge-svg:svg-emit` | command | ta badge writes a self-contained flat SVG (clipPath rounded corners, gradient sheen, centered Verdana text) to .ta/badge.svg. |
| `report-badge-svg:shields-style` | generator | The layout mimics shields.io flat badges: grey #555 label part, colored value part, rx=3 corners, 20px height, 6.5px-per-char width approximation. |
| `report-badge-svg:count-defaults` | command | Without --label/--value the badge defaults to "ta modules: <N> modules · <F> features" read live from ctx.app.registry. |
| `report-badge-svg:color-choices` | utility | --color accepts the shields palette (brightgreen, green, yellow, orange, red, blue, purple, grey, ...) or raw #hex; anything invalid falls back to blue. |

### `report-changelog-gen`

Changelog Generator — Appends a dated, bullet-stat pipeline-run section to CHANGELOG-GENERATED.md from gate/diff artifacts and live registry counts, idempotently per day.

| feature | kind | what it does |
| --- | --- | --- |
| `report-changelog-gen:date-section` | generator | Each run lands under a "## <YYYY-MM-DD> — pipeline run" heading; the newest dated section always sits above older ones. |
| `report-changelog-gen:stat-bullets` | generator | The section body is a bullet list: gate verdict with check counts, diff equal/divergent/error counts with a parity verdict, registry module/feature counts, and the generation timestamp. |
| `report-changelog-gen:idempotent-update` | command | Re-running ta changelog on the same date replaces that day's section in place instead of duplicating it; other dates are preserved untouched. |
| `report-changelog-gen:generated-md` | command | Writes CHANGELOG-GENERATED.md at the project root with a fixed "generated, do not edit" preamble on first creation. |

### `report-diff-explainer`

Diff Explainer — Renders every diff divergence as a human sentence (TYPE changed, float drifted, error identity changed, …) with the top 10 case ids in the proof report.

| feature | kind | what it does |
| --- | --- | --- |
| `report-diff-explainer:reason-english` | report | Each non-equal case becomes one plain-English sentence ("The port returned a different TYPE at $.x", "float drifted beyond tolerance", "error identity changed") suitable for direct human reading. |
| `report-diff-explainer:class-heuristics` | detector | Divergence class is chosen by matching the real reason strings produced by compare.ts/diff.ts (type/number+relEps/error mismatch/threw/NaN/-0 vs +0/string/length/size/key count/timeout). |
| `report-diff-explainer:top10-list` | report | At most ten explained cases are listed (with an overflow note) so the report stays readable on large failures; totals come from the class-count table above it. |
| `report-diff-explainer:case-ids` | report | Every sentence cites the stable case id and unit name so a reader can jump straight to the JSONL row in .ta/cases.jsonl. |

### `report-gh-annotations`

GH Annotations — Renders gate and diff findings as GitHub Actions workflow commands: status/severity to level mapping, file:line mining from details, %-escaped messages, a 10-annotation threshold with overflow notice, and a .ta/gh-annotations.txt emit file for CI piping.

| feature | kind | what it does |
| --- | --- | --- |
| `report-gh-annotations:mapping` | report | Gate fail+error → error, fail+warn → warning, warn/skip → notice; diff divergent/error → error and timeout → warning; pass/equal emit nothing. |
| `report-gh-annotations:file-line-mining` | report | The first file.ts:123 pair found in a check summary/details becomes the annotation's file= and line= properties, so gated findings deep-link to source. |
| `report-gh-annotations:threshold-cap` | policy | At most 10 annotations render (GitHub's documented display cap); the remainder becomes a single notice reporting how many were omitted. |
| `report-gh-annotations:emit-format` | report | Messages are %-escaped (percent, CR, LF, plus the colon inside properties) per the workflow-command spec, and the command list is written to .ta/gh-annotations.txt for cat-piping in CI. |

### `report-junit`

JUnit Report — Renders the gate report as a JUnit-compatible XML testsuite so CI systems can surface per-check pass/fail/skip status.

| feature | kind | what it does |
| --- | --- | --- |
| `report-junit:junit-emit` | command | ta junit writes a JUnit-shaped XML document (xml declaration + single testsuite) to .ta/junit.xml atomically. |
| `report-junit:testcase-per-check` | command | Every gate check becomes one <testcase name="<check>" classname="ta.gate">; pass checks are empty elements, skips carry <skipped/>. |
| `report-junit:failure-escape` | utility | Check names, summaries, and details are escaped for XML (&, <, >, ", ') via a manual esc() before embedding in attributes and text nodes. |
| `report-junit:time-attr` | utility | The testsuite time attribute carries gate.durationMs in seconds and each testcase carries the per-check share, both formatted to 3 decimals. |

### `report-otel-dump`

OTel Dump — Dumps the pipeline run as an OTLP-JSON-lite artifact: phase spans from real case timestamps and gate timing, case/diff/gate metric points, and a service resource — written to .ta/otel-dump.json and previewed in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `report-otel-dump:spans` | report | One span per phase with real timing: ta.record/ta.replay from min/max case timestamps, ta.gate from startedAt + durationMs, each carrying case/check attributes. |
| `report-otel-dump:metrics` | report | Metric points for case counters by phase, diff status counters, gate check counters by status, gate duration gauge and module/feature gauges. |
| `report-otel-dump:resource` | report | The OTLP resource carries service.name/service.version read from package.json (with documented defaults) plus telemetry.sdk attributes identifying this pipeline as the SDK. |
| `report-otel-dump:files` | report | The full dump is written to .ta/otel-dump.json (best-effort — unwritable artifacts dirs still render the markdown section with a truncating JSON preview). |

### `report-prometheus`

Prometheus Text — Renders the pipeline run as Prometheus text exposition: case/diff/gate counters, module/feature/gate-duration gauges, a bench sample-time histogram, HELP/TYPE lines and escaped label values, written to .ta/prometheus.txt.

| feature | kind | what it does |
| --- | --- | --- |
| `report-prometheus:counters` | report | ta_cases_total by phase, ta_diff_cases_total by verdict and ta_gate_checks_total by status — each family only when its artifact exists. |
| `report-prometheus:gauges` | report | ta_modules/ta_features, gate duration, analysis file counts (total/ts/js) and bench speedup render as gauges. |
| `report-prometheus:histograms` | report | Bench passMs samples become ta_bench_sample_ms with 10 fixed le-buckets +Inf, sum and count per impl (original/ported). |
| `report-prometheus:help-type` | report | Every family carries # HELP and # TYPE lines; label values escape backslashes, quotes and newlines per the exposition spec, and the text is also written to .ta/prometheus.txt. |

### `report-sarif`

SARIF Report — Converts gate and diff artifacts into a SARIF 2.1.0 JSON log suitable for GitHub code scanning upload.

| feature | kind | what it does |
| --- | --- | --- |
| `report-sarif:sarif-emit` | command | ta sarif writes a valid SARIF 2.1.0 document (version, $schema, one run with tool.driver and results) to sarif.json at the project root. |
| `report-sarif:level-map` | utility | Check severity/status and diff case status map onto SARIF levels: error→error, warn→warning, skip→note, pass/equal→omitted or none. |
| `report-sarif:rule-ids` | utility | Each result carries a stable ruleId (ta-gate/<check-slug> or ta-diff/<class>) and the driver declares the deduplicated rules array. |
| `report-sarif:artifact-location` | utility | Every result includes locations[].physicalLocation.artifactLocation.uri pointing at the evidence artifact (.ta/gate.json or .ta/diff.json). |

### `report-svg-timeline`

SVG Timeline — Renders the pipeline run as an SVG timeline: per-phase event lanes (record/replay case ticks, the gate duration bar, a synthetic bench lane), a wall-clock axis with ISO endpoints, embedded both inline and as a data-URI image.

| feature | kind | what it does |
| --- | --- | --- |
| `report-svg-timeline:events` | report | Events come from real artifact data: Case.ts timestamps for record/replay, gate startedAt + durationMs for the verify bar, and bench per-op totals as a synthetic post-gate lane. |
| `report-svg-timeline:bucket-lanes` | report | Events bucket into record/replay/verify/bench lanes with per-lane colors; only non-empty lanes render, with case ticks vs duration bars distinguished. |
| `report-svg-timeline:svg-render` | report | A viewBox-scaled 900-wide SVG with XML-escaped labels, an axis line and ISO endpoint timestamps; bar labels carry durations. |
| `report-svg-timeline:data-uri-embed` | report | The same SVG ships base64-encoded as a data:image/svg+xml image link, plus the raw fenced SVG for markdown renderers that inline either form. |

## ai (18 modules, 70 features)

### `ai-agent-harness`

Agent Harness — Builds token-budgeted port task envelopes per recorded unit (ta agents) and verifies ported output against each envelope contract after every `ta port` run, recording a verdict artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-agent-harness:task-envelopes` | command | ta agents groups cases.jsonl by unit and writes one machine-readable port envelope (id, unit, createdAt, evidence counts) per unit into .ta/agent-tasks.jsonl. |
| `ai-agent-harness:token-budgets` | command | Each envelope carries an evidence-scaled, hard-capped token budget (base from --budget or 12k default, max 120k) used as maxOutTokens for the agent. |
| `ai-agent-harness:output-contract` | command | Every envelope declares requireMarkers (port:types) and requireTypeEvidence so the agent output is checkable, not vibes. |
| `ai-agent-harness:verify-hook` | hook | on(port:after) reads .ta/port-manifest.json, checks each ported file for balanced >>>/<<< markers, a port:types marker, and real type annotations, then writes the .ta/agent-verify.json verdict. |

### `ai-case-miner`

Case Miner — Mines additional recorded-case candidates from existing test files: literal-only call sites of known units, sanitized, deduped, and budget-capped before reporting.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-case-miner:extract-calls` | analyzer | AST-lite scanner finds flat call sites of every unit recorded in cases.jsonl inside *.test.* / *.spec.* files and reports file+line for each. |
| `ai-case-miner:sanitize` | analyzer | Only JSON-ish literal arguments survive mining: capped length, control-character-free strings, numbers, booleans, null, and parseable bracketed literals. |
| `ai-case-miner:dedupe` | utility | Every candidate is keyed by unit+canonical-args signature so the same call site in two test files yields one candidate. |
| `ai-case-miner:budget-cap` | policy | Mining is hard-capped at 40 candidates per analyze run; the summary finding reports how many were skipped beyond the cap. |

### `ai-claude-plugin`

Claude Plugin — Scaffolds the Claude Code plugin surface (ta plugin): the .claude-plugin manifest, ta-gate/ta-diff/ta-port slash commands, and a skills directory with a SKILL.md that encodes the evidence-first porting loop.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-claude-plugin:manifest-emit` | generator | Writes .claude-plugin/plugin.json with name, description, and version — the minimal valid Claude plugin manifest. |
| `ai-claude-plugin:commands-emit` | generator | Writes three front-matter slash commands (.claude/commands/ta-gate.md, ta-diff.md, ta-port.md), each embedding the exact shell command and reporting rules. |
| `ai-claude-plugin:skills-scaffold` | generator | Writes .claude/skills/ta-port/SKILL.md: the five-step record→plan→port→verify→gate loop plus the no-any/no-ts-ignore rules. |

### `ai-codex-adapter`

Codex Adapter — Emits the Codex-style agent surface: an AGENTS.md porting contract at the root, per-unit task files from recorded evidence, and a review-mode checklist that refuses approval without replay proof.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-codex-adapter:agents-md-emit` | generator | Writes the AGENTS.md contract (five-rule pipeline, marker protocol, evidence-over-vibes policy) at the project root; existing files are skipped unless --force. |
| `ai-codex-adapter:task-files` | generator | One .ta/codex/tasks/<unit>.md per recorded unit, carrying evidence counts, steps, verification commands, and the envelope budget pointer. |
| `ai-codex-adapter:review-mode` | command | --review writes .ta/codex/REVIEW.md: a five-box checklist where any unchecked box forces a request-changes verdict. |

### `ai-cursor-rules`

Cursor Rules — Emits Cursor rule files for the porting pipeline (ta cursor): always-on policy gates that block merges past replay divergences or red gates, and a paths policy that keeps artifacts machine-managed.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-cursor-rules:rules-emit` | generator | Writes .cursor/rules/ta-pipeline.mdc and ta-types.mdc with proper mdc front-matter (description, globs, alwaysApply); existing files are skipped unless --force. |
| `ai-cursor-rules:policy-gates` | policy | The always-on rule encodes the hard gates: 0 divergences, green `ta gate`, untouched marker blocks, no any/ts-ignore to silence evidence. |
| `ai-cursor-rules:paths-policy` | policy | The TS-scoped rule pins the paths contract: commands run from the repo root, .ta/ artifacts are regenerated (never hand-edited), and ported output follows `ta port` --out. |

### `ai-evidence-store`

Evidence Store — Mints sha256-addressed evidence records per unit from recorded artifacts, each with a computed confidence, an explicit authority level, and a limitations ledger (ta evidence).

| feature | kind | what it does |
| --- | --- | --- |
| `ai-evidence-store:content-address` | utility | Each record is addressed as ev1-<sha256[:16]> over the canonical unit/case/error identity, so the same evidence always yields the same address. |
| `ai-evidence-store:confidence` | utility | Confidence 0–1 blends case volume with replay cleanliness and subtracts an error-ratio penalty; absent replay bounds it to the volume term. |
| `ai-evidence-store:authority` | utility | Every record carries authority "recorded" — the store never mints inferred or assumed records, only runtime-observed ones. |
| `ai-evidence-store:limitations-ledger` | report | Missing replay evidence, remaining divergences, thin (<3 case) and error-heavy (>30% threw) evidence are recorded as ledger entries, never silently dropped. |

### `ai-failure-triage`

Failure Triage — Classifies replay divergences from the diff artifact by likely cause (shape drift, float tolerance, runtime hang, error identity, stack drift, output divergence), clusters them per unit, and hands out remediation hints.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-failure-triage:classify` | analyzer | Every divergent/error/timeout case reason is matched against keyword rules into one of six cause classes, with a documented fallback class. |
| `ai-failure-triage:cluster` | utility | Cases are clustered per cause+unit and ranked by size, so the biggest fixable group surfaces first (capped at 30 findings). |
| `ai-failure-triage:hints` | utility | Each cause class carries a concrete remediation hint (profile switch, tolerance rule, error rewrap, smallest failing input) attached to every finding. |

### `ai-knowledge-graph`

Knowledge Graph — Builds a unit-level facts graph from recorded cases and analysis findings (ta graph), answers tag queries and impact reach, exports Graphviz dot, and renders a summary section in `ta report`.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-knowledge-graph:nodes-edges` | command | Unit nodes (with error/thin/rich tags from case counts) and file nodes (from analysis findings) are linked by mention edges into .ta/knowledge-graph.json. |
| `ai-knowledge-graph:tag-query` | command | --tag filters graph nodes by computed tags (error, thin, rich, file:<path>) and prints the matching node table. |
| `ai-knowledge-graph:impact-reach` | utility | --impact <unit> runs a bounded BFS (2 hops) over undirected edges and reports every node reachable from that unit. |
| `ai-knowledge-graph:dot-export` | generator | --dot emits a Graphviz dot document (ellipses for units, boxes for files) to .ta/knowledge-graph.dot. |
| `ai-knowledge-graph:report-section` | report | The same graph renders as a `ta report` markdown section: node/edge counts, tag distribution, and top-degree nodes. |

### `ai-mcp-driver`

MCP Driver — Drives this tool's own MCP server as a client (ta mcp-drive): spawns the stdio server, performs the JSON-RPC 2.0 initialize handshake, lists the tools, calls a single tool, or replays a batch of calls.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-mcp-driver:connect` | adapter | Spawns `node dist/cli.js mcp` with piped stdio, sends initialize + notifications/initialized, and prints the serverInfo it got back (exit 2 with a build hint when dist is missing). |
| `ai-mcp-driver:tools-list` | command | tools/list is issued right after the handshake and rendered as a table of tool names and truncated descriptions. |
| `ai-mcp-driver:tool-call` | command | --tool NAME (--arguments JSON) issues a timeout-guarded tools/call and prints the returned text content. |
| `ai-mcp-driver:batch-call` | command | --batch <file.json> replays an array of {name, arguments} calls sequentially against the same connection; malformed entries are skipped with a warning. |

### `ai-port-planner`

Port Plan — Builds the multi-step porting plan with artifact-verified checkpoints (ta plan), resumes from the first unfinished step, and supports a no-write dry run.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-port-planner:plan-steps` | command | The canonical record → port → replay → diff → gate step list, each with the exact command to run and the artifact that proves it ran. |
| `ai-port-planner:checkpoints` | utility | A step is done only when its checkpoint artifact (cases.jsonl, port-manifest.json, replay.jsonl, diff.json, gate.json) exists on disk — never self-reported. |
| `ai-port-planner:resume` | command | --resume re-emits the plan starting at the first unfinished step and records the resume index in .ta/port-plan.json. |
| `ai-port-planner:dry-run` | command | --dry prints the plan table and the next-step recommendation without writing the plan file. |

### `ai-port-suggest`

Port Suggest — Ranks recorded units into a porting order: risk from error ratios, effort from the defining file LOC, dependency order from import fan-in, and a merged priority pick list.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-port-suggest:risk-score` | utility | Per-unit risk 0–100 from the recorded error ratio plus a thin-evidence penalty when fewer than 3 cases exist. |
| `ai-port-suggest:effort-model` | utility | Effort 0–100 from the LOC of the file that defines the unit (function/const arrow scan), with a fixed penalty when the defining file cannot be found. |
| `ai-port-suggest:dep-order` | utility | Import fan-in per defining file (relative require/import edges, bounded to 300 files) orders units so the most-imported code ports first. |
| `ai-port-suggest:pick-list` | command | ta suggest writes the ranked pick list with per-unit rationale to .ta/port-suggest.json and prints the top N (--top, default 15). |

### `ai-prompt-fuzzer`

Prompt Fuzzer — Fuzzes prompt templates against schema-hostile slot values: injection payloads (template syntax, role splits, forged markers), oversized values, and malformed slot shapes — each case carrying the JSON schema a robust renderer must still satisfy.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-prompt-fuzzer:inject-corpus` | corpus | Six injection classes (mustache/dollar interpolation, backticks, role-splitting, newline instructions, marker forgery) delivered as slot values that must be treated as data. |
| `ai-prompt-fuzzer:overflow-corpus` | corpus | Slot values sized 4k–64k characters plus numeric-overflow literals (MAX_VALUE e-exponents, past-MAX_SAFE_INTEGER) to stress truncation behavior. |
| `ai-prompt-fuzzer:malformed-corpus` | corpus | Control characters, lone surrogates, zero-width joins, BOM-led strings, an empty slot name, and an unfilled slot in one deterministic case. |
| `ai-prompt-fuzzer:schema-check` | utility | Every generated payload self-describes with the JSON schema (template ≤200 chars, string slots ≤4096) the renderer output must satisfy, plus explicit expect flags. |

### `ai-prompt-library`

Prompt Library — Curated port, critique, triage, and summarize prompt templates for the agent porting harness, rendered with variable slots filled from real recorded case evidence.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-prompt-library:port-prompt` | command | The port template demands evidence-backed signatures, a token budget, and marker-block output; every claim must cite recorded cases. |
| `ai-prompt-library:critique-prompt` | command | The critique template asks for an approve/comment/request-changes verdict against the same evidence the port used. |
| `ai-prompt-library:triage-prompt` | command | The triage template classifies divergences (shape drift, float tolerance, timeout, error identity, output divergence) and asks for the smallest fix. |
| `ai-prompt-library:summarize-prompt` | command | The summarize template caps its own length and requires citing case ids instead of impressions. |
| `ai-prompt-library:slot-render` | utility | {{slot}} rendering with explicit unfilled-slot detection — an unfilled slot is warned about, never silently dropped. |

### `ai-review-bot`

Review Bot — Reviews ported TypeScript with a fixed rule set (any casts, ts-suppressions, unfinished-work markers, untyped exports), merges the verdict with replay divergences, and renders `path:line: [rule]` review comments in `ta report`.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-review-bot:rule-set` | policy | Five line-based rules scan every ported file from the port manifest: any-cast, ts-ignore, ts-nocheck, unfinished-marker, and untyped-export. |
| `ai-review-bot:verdict-merge` | utility | Per-file comments merge into one verdict — any error comment or any replay divergence forces request-changes; warnings cap it at comment; otherwise approve. |
| `ai-review-bot:comment-format` | report | Every hit is formatted as `file:line: [ta-review/<rule>] message` — the same shape a human reviewer or agent would leave. |
| `ai-review-bot:diff-verdict` | report | The replay diff artifact is folded into the review: divergent replay cases downgrade the verdict no matter how clean the source looks. |

### `ai-task-envelope`

Task Envelope — Validates machine-readable agent task envelopes against their schema with a gate check: required keys and types, JSON round-trip stability, and drift against the units that still have recorded cases.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-task-envelope:schema` | policy | The envelope schema (id/unit non-empty strings, ISO createdAt, positive finite budgetTokens, outputContract with requireMarkers + requireTypeEvidence) is enforced row by row. |
| `ai-task-envelope:validate` | check | The gate check parses .ta/agent-tasks.jsonl, counts malformed lines, and fails on any schema violation with row-indexed details. |
| `ai-task-envelope:roundtrip` | check | Every envelope must survive JSON parse→stringify→parse with a byte-stable second serialization; anything else fails the gate. |
| `ai-task-envelope:drift-check` | detector | Envelope units are cross-checked against cases.jsonl: an envelope whose unit lost all recorded cases is reported as drift (warn). |

### `ai-token-budget`

Token Budget — Estimates and caps the token cost of the recorded evidence: a `ta report` section scores every unit against the configured per-unit budget, truncates oversized previews, and names the units to split or re-record.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-token-budget:estimate` | utility | Per-case token estimate (chars/4 + lines/8 over the JSON-serialized input/output/error, JSON-safe with a string fallback) aggregated per unit with the biggest single case. |
| `ai-token-budget:budget-cap` | policy | The per-unit cap comes from config aiTokenBudget (default 8192) and every unit is flagged over/under it in the report table. |
| `ai-token-budget:truncate-preview` | utility | Over-cap units get the heaviest case shown as a 96-character truncated preview with an explicit truncation marker, never a full dump. |
| `ai-token-budget:report-section` | report | The `ta report` markdown section renders the ranked token table, the over-cap list, and a concrete split-or-re-record recommendation. |

### `ai-unit-contract`

Unit Contract — Derives a typed input/output contract per unit from recorded evidence during `ta port`: inferred TS aliases, matching JSON-schema fragments, and a sha256-pinned version inside a reversible marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-unit-contract:shape-infer` | transform | Input and output shapes are inferred through the port context over every recorded case for the unit (maxUnionWidth 5); no evidence means no contract block at all. |
| `ai-unit-contract:json-schema-emit` | transform | The same sketches are mapped to JSON-schema fragments (object/array/map/set/tuple/primitive) and embedded as comment lines in the block. |
| `ai-unit-contract:ts-emit` | transform | Real `export type <Unit>ContractInput/Output` aliases are emitted inside the marker block so the port compiles against evidence-derived types. |
| `ai-unit-contract:version-pin` | utility | The contract version is uc1-<sha256[:12]> over the inferred input\|output type text — identical evidence yields an identical version. |

### `ai-verify-hooks`

Verify Hooks — Post-agent verification chain as a gate check: the project build script, the test script, and the replay diff artifact are each turned into a verdict and merged into one pass/fail/warn/skip result.

| feature | kind | what it does |
| --- | --- | --- |
| `ai-verify-hooks:build-hook` | check | Spawns `npm run build` (180s timeout) when a build script exists; exit != 0 fails the chain and a timeout degrades to warn, absence is an honest skip. |
| `ai-verify-hooks:test-hook` | check | Spawns `npm test` (300s timeout) when a test script exists, with the same fail/warn/skip policy and a trimmed error line in the details. |
| `ai-verify-hooks:diff-hook` | check | Reads the replay diff artifact: any divergent or error case fails, all-equal passes, and a missing artifact is a skip that names the commands to run. |
| `ai-verify-hooks:verdict-merge` | check | Sub-verdicts merge fail > warn > pass (all-skip → skip) with per-hook detail lines and a counts summary in the CheckResult. |

## mcp (12 modules, 53 features)

### `mcp-audit-log`

MCP Audit Log — JSONL audit of every tools/call-shaped invocation (ta runs): caller identity, tool name, a sha256 args-hash, and registration-to-exit latency, buffered in memory and flushed to .ta/mcp-audit.jsonl by the app:exit hook, with a report section aggregating calls, callers, and latency per tool.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-audit-log:caller-id` | hook | The caller is resolved from the OS identity (username@hostname via node:os) with env USER/USERNAME fallback and an explicit "unknown" floor — resolution never throws. |
| `mcp-audit-log:args-hash` | hook | Arguments are serialized deterministically and hashed with sha256, stored as a 16-hex prefix so the ledger proves argument identity without leaking raw values. |
| `mcp-audit-log:latency-ms` | hook | Wall-clock latency is measured from module registration (engine build) to the app:exit event, i.e. the full command lifetime of the audited invocation. |
| `mcp-audit-log:exit-flush` | hook | The app:exit handler records the invocation into the buffer and flushes it as one JSONL append to .ta/mcp-audit.jsonl (mkdir -p first; the buffer only clears on success; failures are swallowed so exit never breaks). |
| `mcp-audit-log:audit-report` | report | A report section aggregates the ledger across runs: per-tool call counts, distinct callers, latency p50/max, and the last args-hash prefix, with an explicit empty-ledger note. |

### `mcp-conformance`

MCP Conformance — A gate check that self-tests the MCP protocol surface: initialize handshake with version negotiation, tools/list descriptor shape, JSON-RPC error shapes (-32700/-32600/-32601/-32602 with id echo, notifications unanswered), and pinned protocol version strings.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-conformance:handshake` | check | The check sends initialize over raw JSON lines and asserts protocolVersion echo, capabilities.tools, and serverInfo — and that unknown client versions downgrade to the server's pinned version. |
| `mcp-conformance:tools-list-shape` | check | tools/list responses must carry one descriptor per tool, each with name and an object inputSchema including a required array — asserted on the live responder output. |
| `mcp-conformance:error-shapes` | check | Malformed JSON answers -32700, missing method -32600, unknown method -32601, unknown tool -32602 — always with the jsonrpc 2.0 envelope and the request id echoed; notifications are never answered. |
| `mcp-conformance:protocol-version` | check | The responder pins its supported versions (2024-11-05 / 2025-03-26), validates their calendar shape, and negotiates down unknown client versions instead of crashing. |

### `mcp-logging-capability`

Logging Capability — Client/server log level negotiation for MCP (ta log-level): the logging/setLevel JSON-RPC method with {} results and -32602 for invalid levels, rank-based verbosity filtering, and notifications/message fan-out to every subscriber.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-logging-capability:set-level` | command | setLevel() applies JSON-RPC logging/setLevel semantics: a valid level (debug/info/notice/warning/err) updates the filter and answers an empty result object; anything else answers -32602 with the expected list. |
| `mcp-logging-capability:verbosity-filter` | command | A message is delivered only when its level rank is at or above the negotiated rank — set warning and info/notice/debug messages are filtered while warning/err pass. |
| `mcp-logging-capability:fan-out` | command | Every delivered message is a notifications/message frame {level, logger, data} pushed to all subscribers; the command registers a collector sink and count-verifies delivery. |
| `mcp-logging-capability:echo-probe` | command | ta log-level runs one echo notification per level through the broker and prints the delivered/filtered table; --json additionally shows the setLevel request/response pair. |

### `mcp-oauth-descriptor`

OAuth Descriptor — Emits RFC8414-style OAuth 2.0 authorization-server metadata for protected MCP servers (ta oauth-meta): issuer and authorize/token/register endpoints, an MCP-method-derived scope catalog, response and grant types, and a TTL stamp with expiresAt.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-oauth-descriptor:metadata-emit` | command | Writes .ta/oauth-metadata.json with the RFC8414-shaped fields (issuer, authorization/token/registration endpoints, response_types, response_modes, grant_types, token_endpoint_auth_methods, resource indicator). |
| `mcp-oauth-descriptor:scope-catalog` | command | scopes_supported is derived from the MCP method families via the METHOD_SCOPES map — tools→mcp:tools + mcp:tools/call, resources→mcp:resources + mcp:read, logging→mcp:admin, … — deduped and sorted. |
| `mcp-oauth-descriptor:endpoint-map` | command | authorize/token/register endpoints are derived from --base-url (default http://localhost:8787), which also fills issuer and the RFC8709-style resource field. |
| `mcp-oauth-descriptor:ttl-stamp` | command | --ttl (default 3600s, clamped to a 60s floor) produces ta.ttlSeconds and ta.expiresAt as an RFC3339 timestamp so clients can re-fetch the descriptor before it expires. |

### `mcp-progress-notifications`

Progress Notifications — Turns record/replay pipeline events into MCP progress notifications: token-keyed notifications/progress frames throttled to one per 250ms, cancellation of missing replay units, a .ta/mcp-progress.jsonl ledger, and a report section rendering it.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-progress-notifications:progress-tokens` | hook | The ProgressSink keys work by progressToken (record:<unit>, replay:<unit>) and each emitted frame is protocol-shaped: {jsonrpc:'2.0', method:'notifications/progress', params:{progressToken, progress, total?}}. |
| `mcp-progress-notifications:throttled-emit` | hook | Ticks become frames only when ≥250ms passed since the last emit or the token completed its total, so bursts of cases cannot flood the notification channel. |
| `mcp-progress-notifications:cancel-tracking` | hook | cancel(token) marks a token cancelled; a replay case with status 'missing' cancels that unit's token, and every later tick is dropped and counted in sink.dropped. |
| `mcp-progress-notifications:case-hooks` | hook | record:case and replay:case handlers tick the sink per case and journal every emitted frame to .ta/mcp-progress.jsonl (best-effort; never breaks the pipeline). |
| `mcp-progress-notifications:progress-report` | report | A report section renders the ledger: per-token last progress, totals, emitted frame counts, and the throttle policy note. |

### `mcp-prompt-registry`

Prompt Registry — Exposes the engine's prompt templates as MCP prompts (ta mcp-prompt-registry): a prompts/list-shaped catalog, prompts/get-shaped rendering with message roles, {{arg}} substitution with required enforcement, and per-prompt argument JSON schemas.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-prompt-registry:prompt-list` | command | The catalog prints as a table (name, arguments with ? marking optional, template size) or as the prompts/list JSON shape {prompts:[{name,description,arguments}]}. |
| `mcp-prompt-registry:prompt-get` | command | --get renders one prompt into the prompts/get shape {description, arguments, messages:[{role:'user', content:{type:'text',text}}]}; unknown names answer -32602 with the known list. |
| `mcp-prompt-registry:prompt-render` | utility | renderPrompt() substitutes {{arg}} template markers from k=v pairs; missing required arguments and unknown argument names both refuse with a -32602 frame listing them. |
| `mcp-prompt-registry:args-schema` | utility | --schema emits each prompt's argument spec as a JSON schema object {type:'object', properties:{<name>:{type,description}}, required:[...]} for schema-check interop. |

### `mcp-rate-limits`

Rate Limits — Token-bucket rate limiting per MCP tool (gate check): capacity-capped buckets with injectable-clock refill, burst refusal with computed retry hints, and per-tool {capacity, refillPerSec} config merged from config.raw.mcpRateLimits over a * fallback.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-rate-limits:token-bucket` | check | Every tool gets its own bucket; take(n) consumes n tokens while they last and reports floor-ed remaining credit alongside the verdict. |
| `mcp-rate-limits:refill` | check | Elapsed time is credited continuously on every read (tokens + elapsed * refillPerSec, capped at capacity) against an injectable clock, making the gate check sleep-free and deterministic. |
| `mcp-rate-limits:burst-refusal` | check | A take beyond available tokens is refused instantly and carries retryAfterMs = ceil(neededTokens / refillPerSec * 1000), verified at 50ms and 1000ms for the two tool policies. |
| `mcp-rate-limits:per-tool-config` | policy | The {capacity, refillPerSec} table defaults per tool with a * fallback and merges partial overrides from config.raw.mcpRateLimits (validated numbers only). |

### `mcp-resource-registry`

Resource Registry — Exposes pipeline artifacts as MCP resources (ta resources): a ta:// URI catalog, live artifact-backed reads (cases, report, analysis, gate, diff), a resolved-config resource, and resources/read-shaped responses with -32602 for unknown URIs.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-resource-registry:uri-list` | command | The ta:// catalog is emitted in the resources/list shape {resources:[{uri,name,description,mimeType}]} via --json, one row per resource. |
| `mcp-resource-registry:cases-resource` | command | ta://cases summarizes cases.jsonl live: case count, distinct units, error-case share — or "not yet recorded" before `ta record`. |
| `mcp-resource-registry:reports-resource` | command | ta://report reads REPORT.md when present and returns its head plus line/byte totals, so clients can preview the latest proof report. |
| `mcp-resource-registry:config-resource` | command | ta://config renders the resolved pipeline config (root, entry, artifactsDir, record/diff/gate/port settings) without touching disk. |
| `mcp-resource-registry:read-protocol` | command | --uri returns the resources/read shape {contents:[{uri,mimeType,text}]} for registered URIs and a JSON-RPC -32602 frame listing known URIs otherwise. |

### `mcp-roots-sampling`

Roots & Sampling — Advertises client-facing MCP capabilities (ta mcp-capabilities): roots/list-shaped workspace roots with file:// URIs, protocol-shaped sampling/createMessage requests gated by a policy, and elicit-lite elicitation/create consent requests.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-roots-sampling:workspace-roots` | utility | buildRoots() advertises roots/list-shaped roots — the resolved project root as a file:// URI plus every extra root configured under config.raw.mcpRoots. |
| `mcp-roots-sampling:sampling-descriptor` | utility | buildSamplingRequest() emits the sampling/createMessage request frame with messages[{role,content:{type:'text'}}], systemPrompt, and maxTokens, carrying a live registry summary as the prompt. |
| `mcp-roots-sampling:sampling-policy` | policy | checkSamplingPolicy() rejects disabled sampling, empty prompts, and maxTokens outside [1, cap] (cap from config.raw.mcpSampling.maxTokensCap, default 4096) and otherwise approves with an auto-approve or ask-user decision. |
| `mcp-roots-sampling:elicit-lite` | utility | buildElicitation() emits the elicitation/create request with a requestedSchema of one required boolean confirm field, ready for user-consent flows. |

### `mcp-server-http`

Streamable HTTP Server — Runs the MCP surface over the Streamable HTTP transport (ta mcp-http): JSON-RPC 2.0 POST frames or batches, SSE-lite GET streams with progress notifications, Mcp-Session-Id sessions, and an Origin allowlist.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-server-http:http-post` | command | Every POST body is one JSON-RPC 2.0 frame or a batch array; initialize, tools/list, tools/call, and ping answer as protocol-shaped results while malformed bodies answer -32700 and missing methods -32600. |
| `mcp-server-http:sse-lite` | command | GET opens a text/event-stream response with keepalive comments and notifications/message frames; POST responses switch to SSE frames when the request Accept header prefers text/event-stream. |
| `mcp-server-http:session-ids` | command | initialize issues an opaque Mcp-Session-Id header; pre-initialize requests get -32002, unknown ids get 404/-32001, and DELETE terminates a session with 204. |
| `mcp-server-http:origin-policy` | command | Origin headers are matched against an allowlist (--allow-origin, comma-separated; a bare host allows any port; default localhost only) and un-allowed origins receive 403 with a JSON-RPC error body before any parsing. |
| `mcp-server-http:progress-out-of-band` | command | ta_slow_echo emits notifications/progress frames carrying the caller progressToken, progress, and total on every open SSE stream while its final result returns in the POST response. |

### `mcp-tool-pagination`

Tool Pagination — Cursor-based pagination for large MCP tool lists (ta page): opaque base64url cursors, stable name ordering, clamped page sizes, _meta.totalCount on every page, and -32602 error frames for invalid cursors.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-tool-pagination:cursor-codec` | utility | Cursors are opaque base64url strings encoding {"o":<offset>}; decode validates the JSON shape and non-negative integer offset, and undecodable cursors answer a JSON-RPC -32602 error frame. |
| `mcp-tool-pagination:page-size` | utility | The requested size is clamped into [1..100] with a default of 10, so a hostile or absent size can never request an unbounded page. |
| `mcp-tool-pagination:stable-order` | utility | Items are sorted by name (localeCompare) before slicing, so identical catalog inputs produce identical pages and cursors never skip or repeat entries. |
| `mcp-tool-pagination:total-count` | command | Every page carries _meta {totalCount, offset, size} and a nextCursor only when more entries remain — the last page has no nextCursor. |

### `mcp-tool-schemas`

Tool JSON Schemas — Draft-lite JSON Schema validation for MCP tool inputs (ta schema-check): recursive type/properties/items checks, required sets, const/enum, additionalProperties rejection, and soft string-to-primitive coercion — with the -32602 error frame invalid arguments produce.

| feature | kind | what it does |
| --- | --- | --- |
| `mcp-tool-schemas:draft-lite-validate` | utility | validateToolInput() recurses through type/properties/items with $-path error strings, e.g. "$.arguments.level expected integer, got string". |
| `mcp-tool-schemas:const-enum` | utility | const enforces exact scalar equality and enum enforces membership; both produce distinct error messages listing the allowed values. |
| `mcp-tool-schemas:required-sets` | utility | required keys are enforced per-object with one $-path error per missing key, and additionalProperties:false rejects unknown keys. |
| `mcp-tool-schemas:soft-coercion` | utility | With coerce=true, "42"→42 (integer/number) and "true"/"false"→boolean are applied before validation and the validated output carries the coerced value. |
| `mcp-tool-schemas:rpc-error-shape` | command | schema-check renders a failing case as the JSON-RPC 2.0 -32602 error frame (data.errors) a server answers invalid tools/call arguments with. |

## kill (14 modules, 56 features)

### `kill-canary-compare`

Canary Compare — `ta canary <unit>` runs a sampled A/B comparison over recorded diff cases: deterministic stride sampling, automatic sample escalation on mismatch, and promote/hold/abort verdicts persisted with per-round metrics.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-canary-compare:stride-sample` | command | Deterministic every-kth-case stride sampling over id-sorted diff cases for the unit, so canary runs are reproducible without a random seed. |
| `kill-canary-compare:mismatch-escalate` | policy | Any mismatch in a sampled round doubles the sample size (bounded by --max-rounds) and re-evaluates, growing coverage exactly as far as the evidence demands. |
| `kill-canary-compare:abort-verdict` | policy | Mismatches at 100% coverage yield an abort verdict, a loud error, exit code 1, and a concrete `ta kill <unit>` recommendation; partial coverage yields hold. |
| `kill-canary-compare:canary-metrics` | report | Per-round sample size, coverage percent, mismatch count, and mismatch ids are persisted to .ta/canary-<unit>.json and rendered as tables. |

### `kill-circuit-breaker`

Circuit Breaker — Error-rate circuit breaker over replay outcomes: the replay:case hook opens a unit's circuit when its rolling error rate crosses the threshold, half-open probes close or re-open it after a cooldown, and env overrides force a state.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-circuit-breaker:error-threshold` | detector | Rolling per-unit error rate over the last N replay events; crossing killBreaker.threshold (default 50% over 4+ events) opens the circuit. |
| `kill-circuit-breaker:half-open-probe` | policy | After the cooldown a unit becomes half-open and the next replay events count as probes: probeNeed good probes close the circuit, one failed probe re-opens it instantly. |
| `kill-circuit-breaker:cooldown` | policy | Open circuits stay open for killBreaker.cooldownMs (default 60s) before the gate check moves them to half-open, preventing hot-loop re-entry. |
| `kill-circuit-breaker:env-override` | check | TA_BREAKER_OVERRIDE_<UNIT>=open\|closed\|half-open forces a unit's state (validated — malformed overrides fail the gate) and is persisted with a note. |

### `kill-config-layer`

Kill Config Layer — Gate check validating the config-file kill section: unit entries in string or object form are normalized and validated, unknown keys are rejected, and every configured unit is resolved through the env > config > registry precedence chain.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-config-layer:section-parse` | check | Parses the kill section (units map, enabled, percent) from the resolved config and rejects arrays or scalars standing in for the section. |
| `kill-config-layer:section-validation` | policy | Every units entry must be original\|port or {state, owner?, reason?} with a kebab-case unit id; unknown keys, bad types, and out-of-range percent values fail the gate with per-entry details. |
| `kill-config-layer:value-layering` | policy | String shorthand entries are layered into the full object form during validation, so one config serves both quick toggles and documented owner/reason transitions. |
| `kill-config-layer:resolved-precedence` | check | For each configured unit the check resolves and prints the live chain — TA_KILL_ALL, TA_UNIT_* env, config, registry file, default port — so the effective side is never ambiguous. |

### `kill-dual-run`

Dual Run — `ta dual` keeps A/B execution bookkeeping over recorded diff cases: per-unit original-vs-port tallies, strict winner selection, auto-demotion of losing units into the kill-switch registry, and mirror request queueing for the shadow report.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-dual-run:ab-bookkeeping` | command | `ta dual status [unit]` tallies equal vs non-equal (divergent/error/timeout) cases per unit straight from .ta/diff.json, one table row per unit. |
| `kill-dual-run:winner-selection` | policy | The port side wins a unit only when every recorded case is equal; any single non-equal case crowns the original, and zero evidence refuses to pick a winner. |
| `kill-dual-run:auto-demote` | policy | When the original wins, the unit is killed in .ta/kill-switches.json under owner kill-dual-run with the exact non-equal counts as reason (skippable with --demote 0). |
| `kill-dual-run:request-mirror` | command | `ta dual mirror <unit> --cases K` queues a shadow-mirror request into .ta/dual-mirror.json (capped at 200) that the shadow-traffic report counts as pending. |

### `kill-emergency-all`

Emergency All — Gate check for the TA_KILL_ALL=original|port global switch: it overrides every per-unit signal, fails the gate while armed, audits each activation, warns loudly only once, and supports explicit acknowledgment.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-emergency-all:global-switch` | check | One environment variable flips every unit to the original (or the port) at once; while armed the check fails the gate with the effective global side spelled out. |
| `kill-emergency-all:override-precedence` | policy | TA_KILL_ALL sits above TA_UNIT_* env flags, the config kill section, and the switch registry; the check reports exactly how many signals per layer are being overridden. |
| `kill-emergency-all:emergency-audit` | check | Each sighting appends {seenAt, value, overridden count} to .ta/kill-emergency.json (capped at 100), so the post-mortem knows when the panic started and what it silenced. |
| `kill-emergency-all:warn-once` | policy | The loud global warning fires only on the first sighting of a given value; later runs say so quietly, and TA_KILL_ALL_ACK=1 marks it acknowledged while the gate still fails. |

### `kill-env-flags`

Env Flags — Gate check that parses TA_UNIT_<NAME>=original|port environment switches, validates their values, resolves the effective implementation per unit through the full precedence chain, and audits the decisions to .ta/kill-env.json.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-env-flags:flag-parse` | check | Maps TA_UNIT_<NAME> variable names to kebab-case unit ids and accepts only original\|port values; malformed names, values, and duplicate units are reported. |
| `kill-env-flags:flag-precedence` | check | Resolves each unit through the documented chain: TA_KILL_ALL > TA_UNIT_<NAME> env > config kill section > .ta/kill-switches.json state > default port. |
| `kill-env-flags:prefix-scan` | check | Scans the whole environment for the TA_UNIT_ prefix so stray or malformed switches are surfaced instead of silently ignored. |
| `kill-env-flags:env-audit` | check | Writes the parsed flags, effective sides, and sources to .ta/kill-env.json as a per-run audit snapshot of the environment control plane. |

### `kill-flap-guard`

Flap Guard — Anti-flapping policy check over the kill audit trail: minimum dwell between toggles, hysteresis against premature revives, and flapping-burst detection, with the per-unit analysis persisted to .ta/kill-flap.json.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-flap-guard:min-dwell` | policy | Any two consecutive toggles of a unit closer than killFlap.minDwellMs (default 60s) are flagged — rapid flip-flopping is the anti-pattern the guard exists to stop. |
| `kill-flap-guard:hysteresis` | policy | A revive arriving before the killed state has dwelt for the full minimum is counted separately as a premature revive, so the report distinguishes indecision from noise. |
| `kill-flap-guard:debounce-window` | policy | Three or more toggles of one unit inside killFlap.flapWindowMs (default 15m) collapse into a single flapping verdict for that unit instead of N separate complaints. |
| `kill-flap-guard:flap-audit` | check | The guard's verdict per unit — toggles, dwell violations, premature revives, flapping flag — is written to .ta/kill-flap.json as its own auditable analysis artifact. |

### `kill-freeze-button`

Freeze Button — Gate check honoring the global freeze file .ta/kill-freeze.json instantly: while present with a live reason (and optional expiry) every gate run fails, expired leftovers warn, and a malformed file fails closed.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-freeze-button:freeze-file` | check | A single .ta/kill-freeze.json file with {reason, by, expiresAt} acts as the global stop button; one gate check reads it for everyone. |
| `kill-freeze-button:hot-check` | check | The file is stat-ed and re-read from disk on every gate run with no caching, so creating or deleting it is honored on the very next check — mid-pipeline freezes included. |
| `kill-freeze-button:freeze-reason` | check | The freeze reports who froze and why (reason and by fields, with explicit defaults when omitted) so the blocked gate output is actionable, not mysterious. |
| `kill-freeze-button:freeze-expiry` | policy | Optional expiresAt lets a freeze lift itself after a deadline; expired files fail as a stale-leftover warning (severity warn) instead of silently disappearing. |

### `kill-gradual-rollout`

Gradual Rollout — `ta rollout` exposes a unit to a percentage of hash-derived cohorts instead of all-or-nothing: stable cohort buckets, validated percentage gates, persisted step schedules, and auto-hold while diffs still diverge.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-gradual-rollout:hash-cohort` | utility | Assigns each cohort key to a stable bucket via sha256(unit:cohortKey) over a 10000-bucket space, so inclusion never re-shuffles between runs. |
| `kill-gradual-rollout:percentage-gate` | policy | Validates the percent flag to 0..100 and includes a cohort when its bucket falls below percent x 100 buckets; the schedule's current step supplies the default. |
| `kill-gradual-rollout:auto-hold` | policy | `ta rollout advance` refuses to step while .ta/diff.json reports non-equal cases for the unit, marking the current step held and exiting nonzero. |
| `kill-gradual-rollout:schedule-steps` | command | `ta rollout plan` persists a from..to step table under .ta/rollout/<unit>.json with per-step pending/active/done/held status that advance/status report on. |

### `kill-health-signal`

Health Signal — Report section exposing per-unit health (healthy / degraded / killed) computed from switch state, breaker state, and diff probe outcomes, exported both as markdown and as a versioned .ta/kill-health.json signal.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-health-signal:health-state` | report | Merges switch state, breaker state, and probe evidence into one healthy/degraded/killed classification per unit, rendered as a report table. |
| `kill-health-signal:degraded-units` | detector | Units surface as degraded while their breaker is half-open or any probe case diverged — distinct from fully killed units, which show who is serving the original. |
| `kill-health-signal:versioned-schema` | report | The signal is written to .ta/kill-health.json with an embedded schemaVersion (1) so machine consumers can detect breaking format changes. |
| `kill-health-signal:probe-summary` | report | Per-unit probe bookkeeping (equal / total diff cases) rides along with each health row, making the evidence behind every state visible. |

### `kill-metrics-export`

Kill Metrics — Report section counting kill-switch events from the audit trail: per-unit switch counts, sliding-window flap detection, machine-readable exposure as .ta/kill-metrics.json, and a config-driven counter reset that never mutates the trail.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-metrics-export:switch-count` | report | Per-unit and total transition counts derived from the .ta/kill-switches.json audit trail, with each unit's last switch time. |
| `kill-metrics-export:flap-detect` | detector | Sliding-window detection flags any unit toggled 3+ times inside killMetrics.flapWindowMs (default 15m) as flapping, both in the table and in the JSON metrics. |
| `kill-metrics-export:metrics-expose` | report | Counters, flapping units, window size, and reset point are written to .ta/kill-metrics.json and rendered as a markdown table — two exposure formats from one render. |
| `kill-metrics-export:counter-reset` | policy | Setting killMetrics.resetBefore to an ISO timestamp excludes all older audit entries from the counters (a logical reset) while the audit trail itself stays untouched. |

### `kill-rollback-store`

Rollback Store — `ta rollback` snapshots the files a swap is about to touch into .ta/rollback/<stamp>/ with sha256 hashes, restores them with one command, verifies the restore afterwards, and notifies through a per-snapshot event trail.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-rollback-store:swap-snapshot` | command | Captures pre-swap copies of the file set (explicit --files or every src in .ta/port-manifest.json) with path-escape protection, recording size and sha256 per file. |
| `kill-rollback-store:one-command-revert` | command | `ta rollback revert <stamp>` restores every snapshotted file in one shot and reports per-file failures instead of stopping at the first. |
| `kill-rollback-store:verify-after` | command | `ta rollback verify <stamp>` re-hashes the working tree against the recorded snapshot hashes and fails loudly on any drift. |
| `kill-rollback-store:notify-trail` | command | Every snapshot, revert, and verify appends a timestamped event to the snapshot's meta.json and logs a notify line, so rollback history is auditable per snapshot. |

### `kill-shadow-traffic`

Shadow Traffic — Mirrors every replay:case outcome into a capped side log (never consumed by the gate) and reports mirrored volume per unit, divergence counts, and the per-op latency delta between the original and ported implementations.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-shadow-traffic:mirror-log` | hook | Every replay:case event is mirrored into .ta/shadow-mirror.jsonl with ts, case id, unit, and outcome — a throwaway copy of the live traffic. |
| `kill-shadow-traffic:diff-count` | report | The section counts non-equal cases per unit from the diff artifact and lists them next to the mirrored volume, so shadowed units line up with their divergence. |
| `kill-shadow-traffic:latency-delta` | report | Computes the per-op latency delta between the original and ported implementations from .ta/bench.json, with an explicit n/a note when bench evidence is missing. |
| `kill-shadow-traffic:safe-discard` | policy | The mirror log is hard-capped at 2000 rows (rotated down to the newest 1000) and is never read by the gate, checks, or exit decisions — pure diagnostics. |

### `kill-switch-registry`

Switch Registry — `ta kill` keeps per-unit kill-switch state with owner and reason in .ta/kill-switches.json, appends every transition to a capped audit trail, and offers bulk kill/revive for all tracked units at once.

| feature | kind | what it does |
| --- | --- | --- |
| `kill-switch-registry:unit-state` | command | Persists per-unit killed/active state with owner, reason, and timestamp; re-issuing the same transition is a no-op that does not pollute the audit trail. |
| `kill-switch-registry:owner-reason` | command | Every transition records an owner (--owner or $USER) and a reason (--reason, explicit default when omitted) so kills are always attributable. |
| `kill-switch-registry:audit-trail` | command | Appends each transition to a capped (500-entry) audit log viewable with `ta kill audit` or per-unit with `ta kill show <unit>`. |
| `kill-switch-registry:bulk-ops` | command | `ta kill all` / `ta kill none` flip every tracked unit (or an explicit --units list) in one command, recorded as a single count-carrying audit entry. |

## swap (12 modules, 48 features)

### `swap-alias-shim`

Alias Shim — Generates alias shim blocks inside ported sources: named re-exports plus default interop from the port target, a provenance banner, and a reversible marker wrapper (kill-switch).

| feature | kind | what it does |
| --- | --- | --- |
| `swap-alias-shim:shim-emit` | generator | Appends a marker-wrapped shim to the ported source that routes the original module name to the port target (swap.shims config or the @ta-port/<basename> convention). |
| `swap-alias-shim:default-interop` | transform | When the original module has a default export, the shim imports the port default under a collision-safe name and re-exports it; absence is preserved explicitly. |
| `swap-alias-shim:named-reexport` | transform | Declared and list-form named exports (including local-as-exported aliases) are re-exported from the port; modules with none fall back to a wildcard `export *`. |
| `swap-alias-shim:banner` | policy | The first lines of the shim record the match->target route, the generator, and the marker id that reverts it, so every shim is self-describing. |

### `swap-conditional-load`

Conditional Load — Emits a marker-wrapped runtime router into ported sources: an env-var check picks original or port (memoized decision), loaders are lazy, and port load failures fall back to the original.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-conditional-load:env-check` | detector | The router reads the env var (default TA_SWAP_USE_PORT) safely via globalThis with a try/catch: unset or any value other than '0' routes to the port. |
| `swap-conditional-load:memoize` | utility | The original-vs-port decision is computed once per process and cached (taSwapMemo), so repeated loads never re-read the env. |
| `swap-conditional-load:lazy` | utility | taSwapLazy wraps any loader so its side effects run only on the first .value() call and the result is cached afterwards. |
| `swap-conditional-load:fallback` | policy | taSwapPick loads the port when routed there but falls back to the original loader when the port load throws, so a broken port never hard-fails consumers. |

### `swap-dry-runner`

Dry Runner — Simulates a dependency swap before anything is written (ta swap-plan): alias resolution, an affected-file import-graph walk, an affected count, and a risk level, all recorded to .ta/swap-plan.json.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-dry-runner:alias-resolve` | utility | Specifiers are resolved against the alias map (--from/--to or --map file) with exact and subpath matching, the same rule the import rewriter applies. |
| `swap-dry-runner:graph-walk` | analyzer | Relative import specifiers are resolved to files and the importer graph is BFS-walked upward from directly affected files to find every transitively affected consumer. |
| `swap-dry-runner:affected-count` | detector | The plan records direct, transitive, and total affected file counts (with capped file lists) so the blast radius is known before the swap. |
| `swap-dry-runner:risk` | policy | A risk score (direct + half-transitive + entry-file weight) classifies the swap as none/low/medium/high and lands in swap-plan.json and the log table. |

### `swap-exports-map`

Exports Map — Generates the ported package.json exports map (ta exports): one subpath per source entry, types-first condition ordering, index sugar, and deprecation wrappers, written to .ta/exports-map.json for manual merge.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-exports-map:subpaths` | generator | Every source entry file becomes one exports subpath (index files collapse to their directory subpath, the root index maps to "."). |
| `swap-exports-map:conditions` | generator | Each entry carries types/import/require conditions plus any --conditions names (e.g. node), pointing at the dist output. |
| `swap-exports-map:types-first` | policy | Condition keys are ordered types-first so type resolution never depends on the runtime condition; --js-first flips the order for consumers that need it. |
| `swap-exports-map:deprecation` | policy | Subpaths listed in --deprecate are wrapped with a deprecated condition and sorted last so they are visually and resolvably distinguishable. |

### `swap-freeze-bundle`

Freeze Bundle — Freezes a reproducibility bundle of the port and its evidence cases (ta freeze) with per-file sha256 checksums, an unfreeze-time verifier, and retention pruning of old bundles.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-freeze-bundle:bundle` | command | Copies manifest/cases/diff/gate artifacts plus package.json and a config snapshot into .ta/freeze/<stamp>/ with a bundle.json manifest. |
| `swap-freeze-bundle:checksums` | utility | Every bundled file gets a sha256 (and byte count) recorded in bundle.json so the bundle is tamper-evident. |
| `swap-freeze-bundle:unfreeze-verify` | check | `ta freeze --verify` recomputes every checksum of the latest (or --bundle) bundle and fails with per-file mismatches instead of a silent restore. |
| `swap-freeze-bundle:retention` | policy | `--keep <n>` (default 5) prunes the oldest bundles after each freeze; only directories containing bundle.json are ever pruned. |

### `swap-gradual-imports`

Gradual Imports — Percentage-based import routing: a stable FNV-1a hash of each file key assigns a 0-99 bucket, buckets under the configured rollout percent route to the port, and every decision is emitted as an auditable marker block.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-gradual-imports:percent` | policy | The rollout percent comes from swap.rolloutPercent (0-100, default 0 = everyone stays on the original — the safe default) and is clamped before use. |
| `swap-gradual-imports:hash` | utility | A 32-bit FNV-1a hash of the stable file key assigns each file a 0-99 bucket; both the transform and the emitted code use the identical implementation. |
| `swap-gradual-imports:stable` | policy | The key is <file>#<unit> and the hash is pure, so re-running the pipeline never re-rolls a file — the same key always lands in the same bucket. |
| `swap-gradual-imports:audit` | detector | Every file gets an exported taRolloutAudit object (percent, key, bucket, routed) plus a logged decision line, so a rollout can be reconstructed exactly. |

### `swap-import-rewriter`

Import Rewriter — Rewrites consumer import/export specifiers from the original dependency to the port, wrapping each rewrite in reversible markers and reporting the touched count; dry-run and idempotent.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-import-rewriter:specifier-map` | transform | Alias entries are read from config (swap.importMap / swap-import-map) as a record or {from,to}[] list; exact and subpath (<from>/x -> <to>/x) specifiers both resolve. |
| `swap-import-rewriter:dry-run` | utility | With swap.dryRun (or swap-dry-run) set, every planned rewrite is logged with its line number and the source is returned unchanged. |
| `swap-import-rewriter:touched-count` | detector | A summary marker block records how many specifiers were rewritten and which aliases matched, so the swap is auditable per file. |
| `swap-import-rewriter:idempotent` | policy | When the rewrite markers are already present the file is skipped, so re-running the port never double-rewrites a source. |

### `swap-marker-restore`

Marker Restore — Restores sources byte-exactly by parsing and stripping swap-family marker blocks (CRLF aware, unterminated blocks untouched), with an env/config kill switch and a restore summary marker.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-marker-restore:parse-markers` | detector | Begin/end marker lines are parsed with a balanced-stack scan that reports unterminated or orphaned blocks instead of guessing. |
| `swap-marker-restore:restore` | transform | Every swap-family block (ids starting with swap-, plus config swap.restoreIds) is removed whole; a summary marker records per-id counts. |
| `swap-marker-restore:crlf-aware` | transform | Block removal consumes the trailing newline of each end marker in both CRLF and LF form, and every byte outside removed blocks is written back exactly as read. |
| `swap-marker-restore:disable-env` | policy | Setting TA_SWAP_RESTORE=0/off/false (or swap.restore=false in config) makes the transform a documented pass-through. |

### `swap-peer-policy`

Peer Policy — Gate check for the peer dependency surface of a swap: required peers must be present, optional peers are tolerated, ranges must be parseable, and peer/dependency major conflicts are flagged.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-peer-policy:peers` | check | Every peer named in swap.peerPolicy.require must appear in peerDependencies; missing ones fail the check. |
| `swap-peer-policy:optional` | policy | Peers marked optional in peerDependenciesMeta are tolerated when absent, and a policy-required peer marked optional is reported as a contradiction. |
| `swap-peer-policy:ranges` | check | Peer ranges are validated: a wildcard '*' warns, a range with no version digits fails as unparseable. |
| `swap-peer-policy:conflicts` | check | A name declared both as peer and as a direct dependency is flagged; disagreeing majors between the two fail the check outright. |

### `swap-swap-report`

Swap Report — Adds a post-swap summary section to `ta report`: files touched, diff stats, a rollback pointer (the `ta unmark` command plus marker id), and a verify link, with graceful notes when artifacts are missing.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-swap-report:files-touched` | report | Reports the number of files the swap touched, preferring .ta/swap-report.json and falling back to the port manifest count, never guessing silently. |
| `swap-swap-report:diff-stats` | report | Renders equal/divergent/error counts (and the replayed total) from the diff artifact or the swap-report diff block, with an explicit unavailable note. |
| `swap-swap-report:rollback-pointer` | report | Emits the exact `ta unmark` command and marker id that byte-exactly reverts the swap (default: strip swap-* marker blocks). |
| `swap-swap-report:verify-link` | report | Points at the verification path (`ta diff` with its live counts, or the record → replay → diff sequence when no diff artifact exists yet). |

### `swap-telemetry-opt`

Telemetry Opt — Renders the opt-in post-swap telemetry descriptor in `ta report`: current opt-in state, the event schema with per-field redaction, a sanitized endpoint, and the transport — emitting nothing while opted out.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-telemetry-opt:opt-in` | policy | Telemetry is off unless config telemetry.optIn is exactly true; the rendered status line makes the current state explicit. |
| `swap-telemetry-opt:events` | report | The descriptor documents five post-swap events (planned, file-rewritten, restored, frozen, verify) with their field schemas. |
| `swap-telemetry-opt:redaction` | policy | Field names matching the redaction key list (default token/secret/authorization/password/apikey) are marked and their values replaced with [redacted] before transport. |
| `swap-telemetry-opt:endpoint` | report | The endpoint comes from config with a default on the unreachable .invalid TLD, and embedded URL credentials are masked in every rendered view. |

### `swap-version-pins`

Version Pins — Pins port dependency versions to .ta/pins.json and detects drift on every gate run: exact locks are enforced, upward drift is a re-pinned bump, removals and downgrades fail.

| feature | kind | what it does |
| --- | --- | --- |
| `swap-version-pins:pin` | check | The first run snapshots every runtime dependency version into .ta/pins.json as the baseline; later runs compare against it. |
| `swap-version-pins:lock` | policy | Pins must be exact x.y.z values — range-shaped pins (or current values) produce explicit unlock warnings instead of silent comparisons. |
| `swap-version-pins:drift-detect` | check | Any pinned dependency that changed or vanished from package.json is reported per name with both versions. |
| `swap-version-pins:bump` | utility | Upward drift (current > pinned) re-pins pins.json automatically and is reported as a warn; downward drift fails the check. |

## state (12 modules, 48 features)

### `state-cache`

Content Cache — Content-addressed cache under .ta/state-cache with sha256 keys, TTL expiry, LRU eviction under a byte cap, and a gate check that exercises all of it plus a persistent site entry.

| feature | kind | what it does |
| --- | --- | --- |
| `state-cache:content-addressing` | utility | put() keys are the sha256 digest of the content itself, so identical content always maps to one stable entry file and index record. |
| `state-cache:ttl-expiry` | detector | Every entry records expiresAt = now + ttl; get() past the expiry prunes the entry file and index record instead of serving it. |
| `state-cache:size-cap` | policy | A byte cap on total cached content is enforced on every put by evicting entries until the cache is under budget. |
| `state-cache:lru` | policy | Each entry tracks hits and lastUsed; get() refreshes recency, and eviction under the cap always removes the least-recently-used entry first. |

### `state-checksums`

Checksums — A gate check that records and verifies sha256 checksums for the state layer (state.json, migrations.json, snapshots) with byte sizes, adopting new artifacts and failing with repair hints on drift.

| feature | kind | what it does |
| --- | --- | --- |
| `state-checksums:sha256` | utility | Every covered artifact is hashed with node:crypto sha256 and measured in bytes; the digest and size are stored together in the manifest. |
| `state-checksums:verify` | check | Later runs recompute digests and byte sizes and compare them against the recorded manifest; any drift fails the check with the expected vs computed prefix. |
| `state-checksums:repair-hint` | detector | Every mismatch or missing artifact produces an actionable hint — restore from a snapshot, re-create via ta migrate/snapshot save, or re-baseline by deleting the manifest. |
| `state-checksums:manifest` | policy | .ta/state-checksums.json records {algo, generatedAt, files:{relPath → {sha256, bytes}}} atomically, and adopts new artifacts whenever a full pass verifies clean. |

### `state-env-overlay`

Env Overlay — A gate check that persists TA_* environment variables as a .ta/state-env.json overlay, layers it over the live env to compute effective values, diffs overlay vs live for drift, and redacts secrets in everything it reports.

| feature | kind | what it does |
| --- | --- | --- |
| `state-env-overlay:record` | utility | On first run the TA_* variables are captured into .ta/state-env.json with a recordedAt stamp — already redacted, so no secret ever lands on disk. |
| `state-env-overlay:apply` | utility | The overlay is layered over a copy of the live process env to compute the effective environment; the running process env itself is never mutated. |
| `state-env-overlay:diff` | detector | Every overlay key is compared against the live env: overlay-only keys and value drift are listed so stale overlays surface at gate time. |
| `state-env-overlay:redact` | policy | Secret-shaped keys (token/secret/password/auth/key) and opaque 16+ char values are masked as ***REDACTED(<8-hex sha256 fingerprint>) in all details and in the stored overlay. |

### `state-events-log`

Events Log — A structured .ta/state-events.jsonl log: pipeline events are appended with derived levels (failed gates are errors, failed checks warns), level-filtered and tailed into a report section, and rotated past a byte cap.

| feature | kind | what it does |
| --- | --- | --- |
| `state-events-log:append` | hook | 22 pipeline events append one JSON line each {ts, level, event, msg}; the level is derived from the event class and its payload (failed gate → error, failed check → warn, unit-level → debug). |
| `state-events-log:filter` | report | The report section filters entries at or above raw.eventsMinLevel (default info) using the debug < info < warn < error ordering. |
| `state-events-log:tail` | report | The section renders the newest raw.eventsTail (default 25) entries as a markdown table with per-level counts over the full log, rotated slot included. |
| `state-events-log:rotate` | policy | When the log grows past 256KB it is renamed to .ta/state-events.jsonl.1 (previous rotation removed), keeping one archived generation alongside the live log. |

### `state-gc`

State GC — `ta gc` sweeps .ta artifacts under retention policies (newest-N archives and snapshots, history trim, stale-by-age files) with a protected state-layer allowlist and --dry-run planning.

| feature | kind | what it does |
| --- | --- | --- |
| `state-gc:policy` | policy | Policies come from flags with defaults: newest 8 case archives, newest 10 snapshots, 500 history lines, 30-day staleness — each independently overridable. |
| `state-gc:sweep` | command | Executes the planned deletions and the history trim (atomic rewrite keeping the newest lines), reporting every action it took. |
| `state-gc:dry-run` | utility | --dry-run prints the full plan (delete/trim per target with its reason) and executes nothing, for safe preview before collecting. |
| `state-gc:protected` | policy | state.json, the lockfile, migrations/checksums/overlay/bundle/sync ledgers and rotation.json are skipped by name no matter their age, plus anything mid-write (tmp files). |

### `state-history`

History — Append-only .ta/state-history.jsonl operation history: pipeline events are appended with human annotations, truncated at 500 entries, and replayed as a report section with per-event counts.

| feature | kind | what it does |
| --- | --- | --- |
| `state-history:append` | hook | Subscribes to the eight pipeline "after"/start events and appends one JSONL entry {ts, event, note, meta} each — append-only, never rewritten except by truncation. |
| `state-history:replay` | report | The report section replays the timeline: a per-event count table plus the newest 8 annotated entries rendered chronologically. |
| `state-history:truncate` | policy | After every append the log is capped at the 500 newest lines via an atomic temp-file rewrite, so the history stays bounded. |
| `state-history:annotate` | utility | Each entry carries a human note (event → action phrase) and conservative meta lifted from the payload (total, cases, files, durationMs, passed) for later reading. |

### `state-lock`

State Lock — Cross-process .ta/state.lock with pid+host stamping, stale detection by age or dead pid, force-break, and timeout-waited acquisition, all exercised by a gate check.

| feature | kind | what it does |
| --- | --- | --- |
| `state-lock:pid-stamp` | utility | The lock is created with O_EXCL and records {pid, host, ts} so any process can identify the owner; release is refused for foreign pids. |
| `state-lock:stale-detect` | detector | A lock older than staleMs (default 30s) OR stamped with a pid that no longer exists (signal-0 probe) is unlinked and re-acquired. |
| `state-lock:force-break` | utility | acquire({force:true}) breaks even a fresh, live-owner lock when the caller explicitly opts in, reported as brokeForce on the handle. |
| `state-lock:timeout-wait` | policy | Acquisition against a held lock retries every 25ms until timeoutMs expires, then returns null — the waited time is measured by the gate check. |

### `state-migrations`

State Migrations — `ta migrate` evolves .ta/state.json through versioned steps with back-compat loading of legacy shapes, one-step rollback, and an append-only audit trail in .ta/migrations.json.

| feature | kind | what it does |
| --- | --- | --- |
| `state-migrations:steps` | transform | Steps v1 (version stamp), v2 (stats counters), v3 (history counter + cacheTTL→cache.ttlMs rename) run in order until the store reaches the latest known schema. |
| `state-migrations:back-compat` | policy | Loading lifts unknown legacy top-level keys into data, treats missing schemaVersion as v0, initializes absent files at the latest schema, and refuses stores from newer schemas. |
| `state-migrations:rollback` | command | --rollback undoes exactly one step using each step's recorded inverse and refuses to go below v1, the earliest reversible schema. |
| `state-migrations:audit` | report | Every init, migrate, and rollback appends {ts, action, from, to, steps} to .ta/migrations.json, capped at the 100 newest entries. |

### `state-query`

State Query — `ta query` answers jq-lite questions against .ta/state.json (or any JSON file): dotted path get with array indices, leaf path listing, array filtering by property, and json/raw output formatting.

| feature | kind | what it does |
| --- | --- | --- |
| `state-query:get` | command | Dotted expressions like data.stats.sets or cases[0].unit resolve through records and arrays; a missing or type-mismatched path exits 1 with the offending expression. |
| `state-query:filter` | command | --filter key=value keeps array elements whose property matches — JSON-parsed equality for numbers/booleans/null, string equality otherwise. |
| `state-query:paths` | utility | --paths enumerates up to 200 leaf paths under the resolved value, using dotted keys for records and [i] for array elements. |
| `state-query:format` | utility | --format json (default) pretty-prints the result; --format raw prints strings bare and other values as compact JSON for shell consumption. |

### `state-remote-sync`

Remote Sync — `ta state-sync` exports the state store, snapshots, and history tail into a sha256-manifested bundle, verifies it before import, and merges it back non-destructively with optional --force.

| feature | kind | what it does |
| --- | --- | --- |
| `state-remote-sync:bundle-export` | command | Packs .ta/state.json, every named snapshot, and the 50 newest history lines into one .ta/state-bundle.json with an explicit note for an absent store. |
| `state-remote-sync:bundle-import` | command | Merges an imported bundle back into the local state layer: snapshots are added only when the name is free, history lines are appended only when not already present, and every decision is logged to .ta/state-sync.json. |
| `state-remote-sync:checksum-verify` | detector | A sha256 digest is recorded per bundle section (state, snapshots, historyTail); export and import both recompute and compare them, and import refuses unverified bundles. |
| `state-remote-sync:merge-strategy` | policy | Import is non-destructive by default: missing keys are filled, differing keys keep the local value, and --force is the explicit opt-in to overwrite conflicts. |

### `state-snapshots`

Snapshots — `ta snapshot` saves, lists, restores, and diffs named copies of .ta/state.json under .ta/snapshots, with overwrite protection and atomic restores.

| feature | kind | what it does |
| --- | --- | --- |
| `state-snapshots:save` | command | Captures the live store into .ta/snapshots/<name>.json with name validation, capture timestamp, and schemaVersion metadata; existing names refuse to be overwritten without --force. |
| `state-snapshots:list` | report | Lists every saved snapshot with its capture time and on-disk size as a summary table; an empty snapshots dir is reported explicitly. |
| `state-snapshots:restore` | command | Writes a snapshot's captured state back over .ta/state.json through the same temp-file + rename atomic write used by the store. |
| `state-snapshots:diff` | detector | Recursively walks current vs snapshot JSON to report added, removed, and changed paths (capped at 50 rows), relative to the snapshot baseline. |

### `state-store`

State Store — `ta state` persists typed JSON values in .ta/state.json with atomic temp-file+rename writes, a schemaVersion stamp, and get/set/dump subcommands.

| feature | kind | what it does |
| --- | --- | --- |
| `state-store:atomic-write` | utility | Every save writes a temp file in the same directory, fsyncs it, then renames it over .ta/state.json — readers never observe a torn file. |
| `state-store:schema-version` | utility | New stores are stamped schemaVersion 3 (the latest migration step) and loads tolerate newer stamps with a warning instead of failing. |
| `state-store:typed-get-set` | command | set parses values as JSON (numbers, booleans, null, objects, arrays) with a string fallback; keys are validated against a strict pattern; get prints the stored JSON. |
| `state-store:dump` | command | ta state dump prints the whole store (schemaVersion, updatedAt, data) plus a summary table of key count and schema version. |

## observ (14 modules, 59 features)

### `observ-alert-rules`

Alert Rules — Evaluates threshold alert rules (gate failures and warnings, diff divergence and errors, case error ratio, slow gate) against recorded evidence with critical/warn/info severity mapping and configurable silence windows.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-alert-rules:rule-set` | policy | Six built-in rules with fixed thresholds: gate-failures (>0, critical), gate-warnings (>3), diff-divergence (>5%, critical), diff-errors (>0), case-error-ratio (>10%), gate-slow (>60s, info). |
| `observ-alert-rules:artifact-eval` | check | Rules read observed values live from the gate context artifacts (gate report, diff report, recorded cases); rules whose evidence is missing are reported as not-evaluable instead of guessing. |
| `observ-alert-rules:severity-levels` | policy | Firing critical rules fail the check (severity error), firing warn rules mark it warn, info-level rules land in details only — the exact severity mapping an Alermanager-style receiver expects. |
| `observ-alert-rules:silence-window` | policy | raw.alertSilence true mutes every rule; an object maps rule ids to ISO until-timestamps (or true) — silenced rules keep their firing state visible in details but never drive the status. |

### `observ-crash-reporter`

Crash Reporter — Captures uncaught exceptions and unhandled rejections into a redacted crash artifact (.ta/crash-report.json) without swallowing the crash, and surfaces a restart hint plus the last crash state in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-crash-reporter:uncaught-intercept` | hook | Installs uncaughtException/unhandledRejection handlers only when no other listener owns the signal; the uncaught handler writes the artifact and re-throws, the rejection handler records then re-throws so it routes through the uncaught path (a WeakSet dedupes the double visit). |
| `observ-crash-reporter:crash-artifact` | hook | Writes .ta/crash-report.json synchronously (mkdir + writeFileSync — no async work pending a fatal exit) with kind, ts, redacted message and stack, sha1 stack fingerprint, node version, pid and redacted argv. |
| `observ-crash-reporter:stack-redact` | policy | Message, every stack line and each argv entry are scrubbed for bearer tokens, JWTs, AWS-style keys and secret assignments before touching disk; the artifact documents its own redaction policy. |
| `observ-crash-reporter:restart-hint` | hook | On app:exit, a captured crash logs the artifact path and a concrete restart hint (rerun; if intermittent, `ta record` the failing unit); the report section also renders the last on-disk crash artifact. |

### `observ-dash-gen`

Dashboard Gen — Renders a status dashboard on every report run — a markdown table of ASCII gauges plus an SVG file with three arc gauges (gate pass ratio, TypeScript share, registry density) refreshed from the live artifacts.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-dash-gen:md-dashboard` | report | Report section with one row per gauge: label, ASCII bar and human value (e.g. "18/25 checks"), plus a missing-data note when artifacts are absent. |
| `observ-dash-gen:svg-gauges` | generator | Writes .ta/dashboard.svg with three stroke-dasharray arc gauges (rounded caps, monospace value text, Verdana labels); color thresholds are green >= 80%, amber >= 50%, red below, grey for no data. |
| `observ-dash-gen:ascii-bars` | report | Each gauge renders a 14-slot ASCII bar (# filled, - empty, middle dots for n/a) with the rounded percentage, so the dashboard survives plain-text reports. |
| `observ-dash-gen:refresh-stamp` | report | Every render regenerates gauges from the current gate/analysis/registry artifacts and stamps the generatedAt time — the dashboard is never a stale cached file. |

### `observ-exporters`

Exporters — Exercises batched, retrying export sinks during gate runs: a JSONL file sink plus an optional HTTP endpoint sink, flushed in configurable batches with exponential backoff and verified by flushed line count.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-exporters:file-sink` | check | The gate check appends batched JSONL records to .ta/exports/gate-export.jsonl and verifies the flushed non-empty line count equals the queued record count. |
| `observ-exporters:fetch-sink` | check | When raw.observ.exportUrl is set, batches POST as { records } via the global fetch with an AbortController timeout; dormancy (no URL configured) is reported explicitly, failure degrades to warn. |
| `observ-exporters:batch-flush` | check | The queue drains in chunks of raw.observ.batchSize (default 4) — records are real environment, config and artifact-listing rows, and the flush reports batch count and depth 0 afterwards. |
| `observ-exporters:retry-backoff` | utility | Every send is wrapped in withRetry: up to raw.observ.retries attempts (default 2) with baseMs * 2^(n-1) backoff between failures; total attempts land in the check details. |

### `observ-health-checks`

Health Checks — Builds a versioned health descriptor for the current run — liveness of the process, readiness of the artifacts a report needs, and dependency probes — written to .ta/health.json and summarized in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-health-checks:liveness` | report | Liveness descriptor built from the live process: pid, uptime in seconds, rss and heapUsed in MB, node version and platform — status "up" while the report is being rendered. |
| `observ-health-checks:readiness` | report | Readiness is "ready" only when analysis.json and gate.json exist in the artifacts dir; missing required files downgrade it to "degraded" and optional artifacts are listed as context. |
| `observ-health-checks:dep-probes` | report | Probes the process, the artifacts directory existence, and the module registry (modules/features counts) — each dependency reports ok plus a human detail line. |
| `observ-health-checks:versioned-schema` | utility | The descriptor carries schemaVersion 1 and probeVersion 1.0.0 plus a per-probe version map, so consumers can reject descriptors they do not understand. |

### `observ-histograms`

Histograms — Observes pipeline phase durations into fixed-bucket histograms, merges snapshots across runs into .ta/histograms.json, and renders every bucket as an ASCII bar with counts and percentages.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-histograms:observe` | hook | Every phase-end event (record/replay/diff/gate/bench/fuzz/port/report :after) with a durationMs/duration/elapsedMs payload is observed into phase.<name>.ms. |
| `observ-histograms:snapshot` | utility | snapshot() freezes a histogram into counts per fixed bound plus sum/count/min/max and a derived mean — no raw observations are retained. |
| `observ-histograms:merge-history` | utility | The report merges the live snapshot with the persisted previous-run snapshot in .ta/histograms.json (elementwise bucket counts, additive sum/count, min/max union) and writes the merged state back atomically. |
| `observ-histograms:ascii-render` | report | Each bucket renders as a # bar scaled to the bucket peak (max 24 chars) with absolute count and percentage of total, per histogram. |

### `observ-logs-tail`

Logs Tail — Adds the `ta logs` command: tail, grep and time-window filtering across every JSONL log artifact in the artifacts dir, with a count-only mode for quick volume checks.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-logs-tail:tail-lines` | command | Prints the last N matching lines (--last, default 20) across all .ta/*.jsonl files with file, timestamp, level, event and msg columns; --file narrows to a single log. |
| `observ-logs-tail:filter-level` | command | --level keeps lines at or above the given level (debug < info < warn < error) and drops lines without a level field; --grep matches case-insensitive substrings and --event filters the event name exactly. |
| `observ-logs-tail:window-since` | command | --since accepts an ISO timestamp or epoch seconds/milliseconds and keeps lines whose ts (ISO or epoch) is at or after it; invalid windows exit 2 with a clear message. |
| `observ-logs-tail:count-mode` | command | --count prints a per-file matched-counts table plus per-level totals instead of the lines, with a scanned/malformed/skipped summary. |

### `observ-metrics`

Metrics — Counts cases, gate checks and analyzed files into counters, tracks registry size as gauges, and buckets phase durations into fixed-bound histograms whose p50/p90/p99 land in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-metrics:counter-inc` | hook | ta_cases_total, ta_gate_checks_total (plus one counter per check status), ta_files_analyzed_total and ta_fs_changes_total increment on the matching bus events; per-unit case series are capped at 32 units. |
| `observ-metrics:gauge-set` | hook | ta_modules and ta_features gauges are (re)set from the live report stats at render time, showing registry size alongside the event-fed counters. |
| `observ-metrics:fixed-buckets` | utility | Histogram observations land in fixed upper bounds [1,2,5,10,25,50,100,250,500,1000,+Inf] per phase (ta_phase_<phase>_ms from durationMs/duration/elapsedMs payloads). |
| `observ-metrics:percentiles` | utility | p50/p90/p99 are computed by walking the cumulative bucket counts to the first bucket covering the quantile target — a documented bucket-bound approximation, plus exact min/max/sum. |
| `observ-metrics:registry-table` | report | Report section listing every metric with kind and value; histograms render as n=, p50=, p90=, p99=, max= in one cell. |

### `observ-opentelemetry-shim`

OTLP Shim — Builds an OTLP-shaped JSON export document from local evidence — resource attributes from package.json, spans from .ta/spans.jsonl, gauge/sum metric families from gate/diff/registry data — and writes it to .ta/otlp-export.json.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-opentelemetry-shim:spans-json` | report | Every parseable span line from .ta/spans.jsonl is placed verbatim into one resourceSpans > scopeSpans > spans array (the tracer already emits traceId/spanId/parentSpanId/unix-nano fields); malformed lines are counted and skipped. |
| `observ-opentelemetry-shim:metrics-json` | report | Emits OTLP gauge families (ta.modules, ta.features) and monotonic cumulative sum families (ta.gate_checks and ta.diff_cases with status attributes) with timeUnixNano data points. |
| `observ-opentelemetry-shim:resource-attrs` | utility | The resource block carries service.name/service.version from package.json plus telemetry.sdk.name/language/version attributes, with documented fallbacks for unreadable manifests. |
| `observ-opentelemetry-shim:compat-profile` | utility | The document embeds a compatibility block (otlpVersion 1.0.0-json, camelCase field style, droppedSpans count) so receivers can detect the shim shape; the whole export lands atomically at .ta/otlp-export.json. |

### `observ-prometheus-text`

Prometheus Text — Renders the run as a Prometheus text exposition — gauges for registry size, counters for gate/diff/case statuses, and histogram bucket families from .ta/histograms.json — written to .ta/prometheus.txt and embedded in the report.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-prometheus-text:exposition-render` | report | Emits the text exposition format: # HELP and # TYPE lines precede every family, samples are name{labels} value, and the full text is written to .ta/prometheus.txt and fenced into the report. |
| `observ-prometheus-text:name-sanitize` | utility | Metric names fold to lowercase with [^a-zA-Z0-9_:] replaced by _ and a ta_ prefix when the first character is a digit, so phase.record.ms becomes phase_record_ms. |
| `observ-prometheus-text:label-escape` | utility | Label values escape backslash, newline and double quote exactly as the text format requires; status labels carry values like "pass"/"divergent". |
| `observ-prometheus-text:type-families` | report | Registry sizes render as gauges, gate checks / diff cases / recorded cases as counters with status labels, and persisted histograms as _bucket{le="bound"} series plus _sum and _count with TYPE histogram. |

### `observ-slog-bridge`

Console Bridge — Bridges console.log/info/warn/error/debug into .ta/console.jsonl structured log lines tagged with the current run context, while keeping the original console behavior untouched and restorable.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-slog-bridge:console-intercept` | hook | Wraps console log/info/warn/error/debug on the first record:before; the original method is always invoked first so console output is byte-identical to an unbridged run. |
| `observ-slog-bridge:level-mapping` | utility | console.log/info map to info, console.warn to warn, console.error to error and console.debug to debug, so downstream level filters work on bridged lines. |
| `observ-slog-bridge:context-tag` | hook | Every record:before arms a fresh runId; bridged lines carry runId and phase ("record" while a run is open, "ambient" otherwise) so noise during recording is separable. |
| `observ-slog-bridge:safe-restore` | hook | The bridge never throws into user code (write failures are counted and dropped) and app:exit restores the pristine console methods; double installs are ignored. |

### `observ-structured-log`

Structured Log — Writes every pipeline event as a redacted JSONL log line with level filtering and debug sampling, and reports per-level log statistics. Log level and sample rate are tunable via raw config keys logLevel / logSample.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-structured-log:structured-fields` | hook | Every logged line carries ts, level, event, msg plus a fields object with the id/unit/check/status/path/durationMs picked from the event payload. |
| `observ-structured-log:level-filter` | hook | Lines below the configured minimum level (raw.logLevel, default info) are dropped before ever touching disk; a failed gate run escalates its gate:after line to error. |
| `observ-structured-log:debug-sampling` | hook | Debug-level per-item lines (record:case, gate:check, ...) are deterministically sampled 1-in-N (raw.logSample, default 5) so high-volume runs do not bloat the log. |
| `observ-structured-log:secret-redaction` | policy | Bearer tokens, JWTs, AWS-style keys, and secret assignments are scrubbed from msg and every field value before the line is appended, with a per-line redacted hit count. |
| `observ-structured-log:log-summary` | report | Report section counting lines per level and per event, redaction totals, malformed lines, and the logs.jsonl byte size. |

### `observ-time-travel`

Time Travel — Renders a timeline of the recorded pipeline events: every timestamped JSONL artifact is merged into one stream, bucketed into adaptive time slices with ASCII bars, and annotated with gap markers and t0-relative offsets.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-time-travel:timeline-build` | report | Merges every .ta/*.jsonl artifact row that carries ts (ISO or epoch) or startTimeUnixNano (unix-nano) into one time-ordered stream with the source file and an event/name/unit/level label per point. |
| `observ-time-travel:bucket-bars` | report | The stream is sliced into adaptive buckets (span/40, floored at 1s) and each bucket renders one ASCII bar scaled to the busiest bucket, with the event count and contributing files. |
| `observ-time-travel:gap-detect` | utility | Wherever consecutive events sit further apart than three bucket widths, a `··· gap Ns ···` marker is inserted so idle stretches between pipeline phases are explicit. |
| `observ-time-travel:relative-render` | report | Bucket timestamps print as +offset from t0 (the earliest observed event) so the timeline reads the same regardless of wall-clock epoch. |

### `observ-tracer`

Tracer — Times every pipeline phase as a span in a parent/child stack and exports OTLP-shaped span JSON to .ta/spans.jsonl; the report shows durations, nesting depth and the slowest span.

| feature | kind | what it does |
| --- | --- | --- |
| `observ-tracer:span-stack` | hook | phase:before opens a span measured with performance.now(); the matching phase:after closes it; unbalanced :after events are ignored defensively and orphans above a closed span are closed implicitly with an implicitlyClosed attribute. |
| `observ-tracer:nested-tree` | hook | A span opened while another is still open reuses the parent traceId and records its spanId as parentSpanId, so concurrent phases nest; point events become zero-duration leaf spans. |
| `observ-tracer:otel-span-json` | utility | Each exported span carries traceId/spanId/parentSpanId/name/kind/startTimeUnixNano/endTimeUnixNano/durationMs plus a status object and attribute map — the OTLP/JSON span field names. |
| `observ-tracer:span-export` | hook | Closed spans are appended one-per-line to .ta/spans.jsonl with a fire-and-forget write that can never reject into the pipeline. |
| `observ-tracer:span-report` | report | Report section rendering every recorded span with name, tree depth, duration and status, plus distinct trace count and the slowest span highlighted. |

## interop (16 modules, 64 features)

### `interop-buffer-view`

Buffer View — DataView-safe accessors with bounds checks and clamp mode — self-tested on every gate run — plus a source scan flagging raw DataView/typed-array accesses that lack a nearby bounds guard.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-buffer-view:safe-read` | utility | readU32/readF64 pre-check bounds and only then touch the DataView — endianness is always explicit (little flag fixed at construction). |
| `interop-buffer-view:safe-write` | utility | writeU32/writeF64 mask values (>>> 0) and pre-check bounds so a bad offset can never corrupt adjacent struct memory. |
| `interop-buffer-view:bounds-check` | check | Every accessor runs the integer/range pre-check throwing a structured RangeError (`[offset, end) exceeds N bytes`); the check also flags unguarded raw accesses found in project sources. |
| `interop-buffer-view:clamp-mode` | utility | clampOffset folds NaN/negative/huge offsets into the last valid slot (byteLength - size), and readU32Clamped uses it — the same discipline recommended to call sites. |

### `interop-c-abi`

C ABI Bridge — Emits a fa_call/fa_free-style JSON-over-C ABI bridge from a symbol definition JSON — C header, TypeScript declarations, errno mapping with retryable/fatal classes, and generation-guarded handle lifetimes.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-c-abi:decl-emit` | generator | Typed per-symbol wrappers (i32→number, i64→bigint, *u8→Uint8Array, *char→string) plus FaRequest/FaResult/FaBridge bridge types are emitted to cabi-bridge.ts. |
| `interop-c-abi:header-emit` | generator | cabi-bridge.h declares fa_call(const char*)/fa_free(char*) externs with a C++ guard and the generated dispatch table comments. |
| `interop-c-abi:errno-map` | utility | A 22-entry Linux errno table with retryable (EINTR/EAGAIN/EBUSY) and fatal (EIO/EBADF/ENOMEM/EFAULT) classes is emitted and used for bridge error classification. |
| `interop-c-abi:handle-guard` | check | fa handles pack (slot, generation); release invalidates, slot reuse bumps the generation so stale/double-free lookups throw RangeError — self-tested on every run before artifacts are written. |

### `interop-deno-ffi`

Deno FFI — Emits typed Deno FFI declarations from dlopen symbol entries in the source — FFI type mapping, pointer+len buffer argument discipline, and UnsafePointerView string decoding notes.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-deno-ffi:symbol-scan` | transform | Every `name: { parameters: [...], result: ... }` entry inside a Deno.dlopen call site is scanned with line-anchored regexes and becomes a typed lib.symbols declaration. |
| `interop-deno-ffi:type-map` | utility | i8..u32/f32/f64 map to number, i64/u64 to bigint, pointer to Deno.UnsafePointer \| null, void to void; unmapped types are called out explicitly instead of guessed. |
| `interop-deno-ffi:buffer-args` | transform | pointer followed by a length type is detected as a buffer pair and typed Uint8Array with a pass-the-view-directly note and the UnsafeBufferView lifetime discipline. |
| `interop-deno-ffi:string-decode` | transform | pointer results carry the decoding recipe (new Deno.UnsafePointerView(ptr).getCString()) and the next-call invalidation caveat for C-managed strings. |

### `interop-embind-config`

Embind Config — Emits an Emscripten embind build from a normalized config — emcc flag set with preset, memory growth and INITIAL_MEMORY, EXPORTED_RUNTIME_METHODS runtime surface, MODULARIZE loader, and disk-verified preload files.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-embind-config:flag-presets` | generator | size (-Oz --closure 1), speed (-O3) and debug (-O0 -g --profiling) presets expand into the full emcc flag line with memory growth and INITIAL_MEMORY normalization. |
| `interop-embind-config:exported-runtime` | generator | A curated EXPORTED_RUNTIME_METHODS list (HEAP views, getValue/setValue, UTF8 helpers, ccall/cwrap, addFunction, FS) is emitted and overridable from config. |
| `interop-embind-config:modularize-loader` | generator | When modularize is on, -sMODULARIZE=1 -sEXPORT_NAME=<name> is emitted together with a generated async loader that resolves the factory and instantiates with caller imports. |
| `interop-embind-config:preload-verify` | check | Every --preload-file entry is checked for existence on disk before being emitted; missing entries are reported so the emcc failure is diagnosed early. |

### `interop-ffi-decl-gen`

FFI Decl Gen — Emits extern-style FFI declarations from `// ffi:` hints in the source — mangled symbol names with byte-size decoration, snake/camel aliases, arity annotations, and sync plus async Promise variants.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-ffi-decl-gen:mangle` | utility | C names are decorated stdcall-style with the summed argument byte sizes (i32→4, f64→8, pointer→8 …) and prefixed `__ta_` as the binding key. |
| `interop-ffi-decl-gen:alias` | transform | Every declaration records the snake_case <-> camelCase alias pair in both directions with the source line it came from. |
| `interop-ffi-decl-gen:arity` | transform | Parameter lists are generated with typed, alphabetized parameter names and annotated `arity N` so call-sites can be arity-checked against the extern. |
| `interop-ffi-decl-gen:sync-variants` | generator | The [async] flag additionally declares `<name>Async: (...) => Promise<Ret>` documenting the napi thread-pool to loop-thread handoff. |

### `interop-ffi-error-model`

FFI Error Model — Enforces the errno/Result mapping discipline at FFI boundaries: a self-tested errno table with retryable/fatal/permanent classes, canonical messages, and a scan for unmapped errno returns and permanent-errno retry loops.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-ffi-error-model:errno-map` | utility | A 22-entry Linux errno table (number, name, description) backs both the emitted model and the boundary scan; uniqueness is verified live each run. |
| `interop-ffi-error-model:classify` | utility | Every errno maps to retryable (EINTR/EAGAIN/EBUSY), fatal (EIO/EBADF/ENOMEM/EFAULT) or permanent — the class decides what the caller may do with the failure. |
| `interop-ffi-error-model:retry-policy` | check | Retry loops are audited: retrying is only legitimate for the retryable class; retry code that references permanent errnos (EINVAL/EPERM/ENOENT) is flagged. |
| `interop-ffi-error-model:message-format` | check | Canonical boundary messages follow `NAME(number): description` (e.g. EAGAIN(11): Resource temporarily unavailable), verified by a round-trip self-test on every run. |

### `interop-napi-async`

NAPI Async — Generates NAPI async-worker scaffolding from detected patterns — thread-safe function bridges, bounded work queues with in-flight ceilings, a fixed cancellation ordering, and explicit block/drop backpressure policies.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-napi-async:tsfn-bridge` | generator | Marks (or detected napi_create_threadsafe_function usage) emit a bridge spec: env + call_js_cb + context + max_queue_size wired to the declared queue capacity. |
| `interop-napi-async:bounded-queue` | generator | queue=/workers= markers (defaults 64/4, clamped to 4096/64) define the bounded FIFO and the in-flight ceiling (queue + workers) per work function. |
| `interop-napi-async:cancel-ordering` | policy | The cancel flag emits the fixed abort sequence (AbortSignal -> cancel tsfn -> drain callbacks -> delete async work); its absence is called out as unabortable work. |
| `interop-napi-async:backpressure-policy` | policy | backpressure=block surfaces EAGAIN on a full queue (caller retries); backpressure=drop discards the oldest queued unit with a dropped counter and requires idempotent results. |

### `interop-napi-decl`

NAPI Decls — Generates .d.ts declarations for napi addons from `// napi:` symbol-table comments — overload sets, owned-buffer lifetimes with paired free functions, and async Promise results.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-napi-decl:symbols` | transform | Every `// napi: name(params): ret` line becomes an `export declare function` with normalized TypeScript parameter types. |
| `interop-napi-decl:overloads` | transform | Symbols sharing a name are grouped and annotated `overload i/n`, emitting a legal TS overload set. |
| `interop-napi-decl:lifetimes` | generator | The [owned] flag marks caller-owned buffers, documents ownership at the recorded source line, and emits the paired `<name>_free(handle)` release declaration. |
| `interop-napi-decl:async-results` | transform | The [async] flag wraps the return type in Promise<T> (unless already a Promise) with a note that the value resolves from the libuv loop thread. |

### `interop-prebuilt-cache`

Prebuilt Cache — A prebuilt native-binary cache keyed by the ABI fingerprint (node ABI, napi version, platform, arch, build flags): binaries are stored with sha256 manifests, restored on cache hits, and re-verified every gate run.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-prebuilt-cache:cache-key` | utility | The key is a sha256-truncated ABI fingerprint (node modules version + napi + platform + arch + optional prebuiltFlags from config.raw) with a human-readable label. |
| `interop-prebuilt-cache:store` | check | Every project .node binary (node_modules and .ta excluded) is copied into the keyed cache directory with byte size and sha256 recorded in the manifest. |
| `interop-prebuilt-cache:restore` | check | When local binaries are missing but a cache-hit manifest exists, each recorded binary is copied back to its original relative path and counted as restored. |
| `interop-prebuilt-cache:verify` | check | Each cached file is re-hashed and size-compared against the manifest entry on every run; any mismatch fails the check as a corrupted cache entry. |

### `interop-quickjs-sandbox`

Sandbox Harness — Deterministic sandbox harness on node:vm — seeded Math.random, frozen Date.now/performance.now, a configurable globals allowlist, an interrupt instruction budget, and a two-run sink comparison that proves determinism.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-quickjs-sandbox:deterministic-run` | command | The script executes twice in fresh contexts with identical seeds; console sinks and errors are compared so non-determinism (real clock, host state) is detected, not assumed away. |
| `interop-quickjs-sandbox:instruction-budget` | command | The --budget ms ceiling arms V8 interrupt on both runs; a script that outruns it is reported as interrupted (timeout classification), never left spinning. |
| `interop-quickjs-sandbox:globals-allowlist` | policy | The base pure-JS globals list is filtered by --globals; denied names are reported, unknown requested names warned, and require/process/fetch/timers are never provided. |
| `interop-quickjs-sandbox:seeded-random` | utility | Math.random inside the realm is a seeded xorshift32 generator, so randomized scripts reproduce byte-identically across runs; Date.now and performance.now are pinned to a fixed epoch. |

### `interop-struct-layout`

Struct Layout — Computes packed-struct layouts from ta-struct comments with real alignment rules (natural alignment, tail padding), verifies asserted field offsets, audits DataView endianness explicitness, and records layout tables as an artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-struct-layout:align-rules` | check | Natural alignment per C type (i8→1, f16→2, i32/f32→4, i64/f64/ptr→8, f128→16) with packed structs collapsing to align 1. |
| `interop-struct-layout:size-calc` | check | Struct size is the aligned end of the last field plus tail padding to the struct alignment (skipped entirely when packed). |
| `interop-struct-layout:offset-verify` | check | Field assertions `name @N` are compared against the computed offset; any mismatch is a layout failure with expected vs asserted values. |
| `interop-struct-layout:endian-explicit` | check | DataView get/set calls for 16/32/64-bit accessors must pass an explicit littleEndian boolean; implicit platform endianness is flagged. |

### `interop-symbol-version`

Symbol Version — ABI version stamping and guard: NODE_MODULE_VERSION compat matrix for the running Node, an ABI hash of the exported symbol surface with a persisted baseline, entry-point version-pin auditing, and semver bump enforcement on ABI drift.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-symbol-version:compat-matrix` | utility | A recorded NODE_MODULE_VERSION -> Node major matrix (72→12.x … 131→23.x) resolves the running ABI and reports unknown ABIs as unmatrixed. |
| `interop-symbol-version:abi-hash` | check | The exported symbol surface (manifest out files, sorted file#export units) is sha256-hashed to a 16-hex ABI fingerprint persisted as the artifacts baseline. |
| `interop-symbol-version:version-guard` | check | Sources are scanned for napi_module_init / NODE_MODULE_VERSION / process.versions pins — .node binaries present without any pin are flagged. |
| `interop-symbol-version:semver-bump` | policy | ABI-hash drift is compared against the package.json version: an unchanged version means a bump decision is still owed; a moved version is recorded as the bump. |

### `interop-typelib`

Typelib — A d.ts writer for embedded typelib catalogs: pretty-printed interfaces/enums with JSDoc, duplicate ids merged (field union + scalar union), and ref: cross-references resolved to emitted type names.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-typelib:printer` | generator | The writer API renders struct kinds as `export interface`, enum kinds as string-literal unions, and alias kinds as `export type` aliases, with nested array suffix support. |
| `interop-typelib:jsdoc` | transform | doc fields on types and fields become /** */ JSDoc comments immediately above the printed declaration they document. |
| `interop-typelib:merge` | utility | Types declared under the same id are merged: fields union with later-wins docs/optionality, enums union their values, and conflicting scalar fields widen to a union type. |
| `interop-typelib:refs` | transform | ref:<Id> field types resolve to the emitted type name when present; unresolved refs print as `unknown` with an explicit unresolved-ref note. |

### `interop-wasm-bindgen`

Bindgen Decoder — Decodes wasm-bindgen ABI descriptors from a wasm binary — describe-static opcode map, snake/camel glue-name mapping, and a regenerated typed JS glue shim written to the artifacts dir.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-wasm-bindgen:parse` | command | LEB128 walk of type/import/function/export sections extracting function arities and the full export table. |
| `interop-wasm-bindgen:descriptor-map` | command | `__wbindgen_describe_<n>` statics are called on an instantiated module and decoded against a documented opcode subset; unknown codes are reported raw. |
| `interop-wasm-bindgen:glue-names` | utility | Maps wasm snake_case exports to JS camelCase glue names and verifies the inverse mapping round-trips. |
| `interop-wasm-bindgen:rebuild` | generator | Regenerates a typed JS glue shim (async init loader + per-export wrappers with arity-derived parameters) as bindgen-glue.js. |

### `interop-wasm-loader`

WASM Loader — Instantiates wasm from a binary file with generated import stubs: probes sections, emits a stub imports module, instantiates, and reports the live memory view and export kinds.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-wasm-loader:instantiate` | command | Feeds the binary plus the generated stub imports object to WebAssembly.instantiate and reports export kinds from the live instance. |
| `interop-wasm-loader:import-stubs` | generator | Every wasm import (func/table/memory/global) gets a typed stub value for live instantiation and a matching line in the generated wasm-imports.js module. |
| `interop-wasm-loader:memory-view` | command | Decodes declared memory limits (min/max pages from the limits flags) and reports the instantiated memory buffer size in bytes and pages. |
| `interop-wasm-loader:probe` | command | Hand-rolled magic check plus LEB128 section walk listing every section id, name and byte size, plus import/export tables. |

### `interop-wasm-opt`

Wasm Opt — Gate check for wasm-opt invocations in build scripts — flag sets are classified against size/speed/debug presets, the shrink-start flag set is verified, memory page budgets validated against 64KiB units, and bulk-memory enabling is audited.

| feature | kind | what it does |
| --- | --- | --- |
| `interop-wasm-opt:presets` | policy | Every wasm-opt invocation is classified as an exact preset match, a preset fragment (with the missing flags listed), or ad-hoc flags outside every preset. |
| `interop-wasm-opt:shrink-start` | check | Size-oriented invocations must carry the full shrink set: -Oz plus strip-debug, strip-producers, coalesce-locals, merge-blocks and remove-unused-module-elements. |
| `interop-wasm-opt:page-budget` | check | --initial-memory and --max-memory values are parsed (equals or space form) and validated as whole 64KiB pages with max >= initial. |
| `interop-wasm-opt:bulk-memory` | check | Invocations lacking --enable-bulk-memory are flagged when the same file references memory.copy or memory.fill ops. |

## profile (14 modules, 57 features)

### `profile-allocation-tracker`

Allocation Tracker — Gate check emitting gc-guarded allocation signals: quiet-heap guard, object-churn growth per op, bytes per string concat, and retention of dropped references, all measured in-process via v8 heap statistics.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-allocation-tracker:gc-guard` | check | Samples used_heap_size every 5ms (up to 24 rounds) and only trusts measurements when the last three drifts stay under 32KB; noisy heaps are warned, not silently measured. |
| `profile-allocation-tracker:growth` | check | Churns 15,000 small objects across 20 batched allocations (refs dropped per batch) and reports measured bytes per object plus the total delta. |
| `profile-allocation-tracker:concat-count` | check | Performs a counted 4,000-step string concat probe and reports bytes per concat; a threshold (allocBytesPerConcatWarn, default 128) turns over-allocation into a warn. |
| `profile-allocation-tracker:retention` | check | Holds 2,000 objects while referenced, drops the only reference, waits a 50ms release window (no forced GC), and reports how many bytes remained attributed. |

### `profile-baseline-diff`

Profile Baseline Diff — Compares the current CPU profile with the saved baseline in the report: real self-time movers, newly hot functions, resolved hotspots, and a jitter-aware noise floor.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-baseline-diff:delta` | report | Per-function self-time delta (current minus baseline), sorted by absolute change, with baseline/current columns and a total-time header. |
| `profile-baseline-diff:new-hot` | report | Functions with >= 3% self share in the current profile that did not exist in the baseline — freshly introduced hotspots. |
| `profile-baseline-diff:resolved` | report | Baseline functions with >= 3% self that disappeared or fell below 30% of their baseline self time in the current profile. |
| `profile-baseline-diff:noise` | report | Deltas within max(1% of total, two sampling intervals, 0.5ms) are classified as noise and excluded from the movers table, with the count reported. |

### `profile-call-tree`

Call Tree — Rolls profile edges into a single merged call tree for the report: per-position self time, recursion marks, fanout flags, a depth cap, and below-threshold pruning with visible totals.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-call-tree:fanout` | report | Shows each node call-site fanout (distinct merged children) and flags fanout above 25 with a warning marker; the section footer reports the max fanout. |
| `profile-call-tree:recursion` | report | Self- and mutual-recursion back-edges are detected during construction and rendered as ↻rec marks with the attributed milliseconds instead of looping the tree. |
| `profile-call-tree:depth-cap` | report | Frames below depth 8 are folded into a counted, time-summarized bucket so deep stacks stay readable. |
| `profile-call-tree:prune` | report | Subtrees under 1% of root total are pruned and reported as a count plus the milliseconds they represented; the render itself is capped at 300 rows. |

### `profile-covered-by`

Covered-By Rule — Gate check enforcing the fast-anything covered-by rule: the declared target frame must cover at least 90% of attributed self time (V8 pseudo-frames exempted) before an optimization is considered covered.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-covered-by:cover-check` | check | Computes the target subtree share of attributed time from the profile artifact caller->callee edges, cycle-safely. |
| `profile-covered-by:ninety-pct` | check | Fails the verdict below 90% coverage; the threshold is configurable as coveredByThreshold in ta.config.json. |
| `profile-covered-by:exemptions` | check | Subtracts V8 pseudo-frames (names wrapped in parentheses, e.g. (garbage collector), (program), (idle)) from the denominator before judging coverage. |
| `profile-covered-by:verdict` | check | Pass/warn verdict names the target, the covered percentage, the exempted milliseconds, and the top uncovered offender functions. |

### `profile-cpuprof-parse`

CPU Prof Parser — Parses V8 .cpuprof/.cpuprofile sampling profiles with per-sample self-time attribution, caller->callee edges, and multi-profile merge into .ta/profile-cpuprof.json for the profile reporters.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-cpuprof-parse:nodes` | utility | Builds the id-keyed node graph with parent links from children[] and function@url:line keys, with a synthetic (root) for top-level nodes. |
| `profile-cpuprof-parse:samples` | utility | Reads samples[] + timeDeltas[] (negative deltas clamped to zero) and reports the true sample count used for attribution. |
| `profile-cpuprof-parse:self-time` | utility | Charges each sample microsecond delta to its leaf node, then rolls self time up per function and per caller->callee edge; hitCount x --interval is the fallback when no sample stream exists. |
| `profile-cpuprof-parse:merge` | command | Accepts a comma-separated --file list plus positional paths and merges functions and edges by key so repeated runs accumulate. |
| `profile-cpuprof-parse:baseline-emit` | command | --save-baseline writes the identical rollup to .ta/profile-baseline.json (role:baseline) for the profile baseline diff reporter. |

### `profile-event-loop-lag`

Event Loop Lag — Gate check metering event-loop lag with percentiles: 1ms timer drift samples over a bounded window, worst rolling bucket, and a setImmediate drain rate, with a configurable p95 threshold.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-event-loop-lag:meter` | check | Schedules 1ms timers and records each tick fire-time drift (actual minus scheduled) as a lag sample; negative drift clamps to zero. |
| `profile-event-loop-lag:p95` | check | Computes p50/p95/p99 lag by linear-interpolated quantiles; the check warns when p95 exceeds eventLoopLagP95Ms (default 10ms). |
| `profile-event-loop-lag:window` | check | Measurement runs inside a bounded window (eventLoopLagWindowMs, default 250ms, clamped 100–2000ms) and reports the worst rolling 10-sample bucket inside it. |
| `profile-event-loop-lag:drain` | check | Times a 300-hop setImmediate chain and reports microseconds per hop — the macrotask queue drain speed under current load. |

### `profile-flame-summary`

Flame Summary — Adds a flame summary to the report: the top frames by subtree time with source links, and a hand-built SVG icicle chart where width encodes subtree time and depth encodes call depth.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-flame-summary:top-frames` | report | Ranks the top 10 frames by cycle-safe subtree total (self plus callee subtrees) with self milliseconds and share of total. |
| `profile-flame-summary:icicle-svg` | generator | Renders a 960px SVG icicle: rect width is subtree-time share, rows are call depth with a warm depth-hue palette, and rect titles carry self/total milliseconds. |
| `profile-flame-summary:prune` | report | Subtrees under 0.5% of total are pruned from the chart and counted in the cutoff note, keeping the SVG under 200 rects. |
| `profile-flame-summary:source-links` | report | Frames with a url and line become markdown links to repo-relative file#Lline anchors; frames outside the project root stay plain code spans. |

### `profile-heap-summary`

Heap Summary — Adds a heap snapshot-lite section to the report: per-constructor self histogram, first-level retained estimates, >= 5% suspects, and growth delta against the previous snapshot.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-heap-summary:retained-estimate` | report | Retained size per constructor is estimated as self plus the self size of nodes whose only in-edge comes from it (first-level exclusive retention), computed from the flat nodes/edges arrays. |
| `profile-heap-summary:histogram` | report | Aggregates object count and self bytes per constructor name via the snapshot strings table and renders the top 12 with self share. |
| `profile-heap-summary:suspects` | report | Flags constructors whose retained estimate crosses 5% of the heap, the classic leak suspects, and lists the top five. |
| `profile-heap-summary:delta` | report | When two snapshots exist, diffs per-constructor self size (newest minus previous), reporting growths above 1KB and new constructors above 1% self. |

### `profile-hotspots`

Hotspot Rank — Ranks hot functions by self time in the report, computes subtree totals from call edges, pinpoints the outermost-loop frame worth optimizing, and flags below-resolution inline candidates.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-hotspots:self-sort` | report | Ranks all attributed functions by self milliseconds with self share, subtree total, call depth, and caller count columns. |
| `profile-hotspots:outermost-loop` | report | Descends from (root) through pass-through frames (single child >= 80% of subtree, own self < 20%) to the outermost frame enclosing the hot loop — the fast-anything optimize-here target. |
| `profile-hotspots:inline-cost` | report | Flags functions with >= 50 hits whose per-hit self time is below the sampling interval: their cost is call overhead, so they are prime inline candidates. |
| `profile-hotspots:top-n` | report | Renders the top 15 rows plus total attributed milliseconds and sample count header, with a missing-artifact note instead of an empty crash. |

### `profile-inspector`

Inspector Session — Wraps a node:inspector session as `ta inspect`: relays notifications, posts arbitrary inspector methods, captures CPU profiles with guaranteed stop, and streams heap usage or a full heap snapshot into .ta/.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-inspector:session` | command | Opens one in-process Session per run (connect/disconnect in finally) and writes a session log with timestamps to .ta/profile-inspect.json. |
| `profile-inspector:start-stop` | command | --profile enables Profiler, sets a 1ms sampling interval, starts, waits --duration, and stops in a finally block so the profile is captured even on failure; the raw file lands in .ta/prof/inspect.cpuprofile. |
| `profile-inspector:heap` | command | Default mode reads Runtime.getHeapUsage (used/total MB); --snapshot instead streams a full HeapProfiler snapshot to .ta/heap/inspect.heapsnapshot for the heap summary reporter. |
| `profile-inspector:relay` | command | Subscribes to inspectorNotification, filters by --relay prefix (empty = all), logs up to 200 relayed events into the session log, and reports the relayed count. |

### `profile-io-matrix`

IO Matrix — Counts fs/net/syscall-style call sites across the project source and renders the per-file IO matrix with density per 100 lines and explicit scan caps.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-io-matrix:counts` | report | Counts every `.method(` invocation in scanned source files (cap 400 files / 1MB each) plus bare `fetch(` calls, per file. |
| `profile-io-matrix:classify` | report | Classifies each call site into the fs, net, or sys bucket by method-name tables (fs module reads/writes/streams; net/dns/http; child_process/os/process syscall-style names). |
| `profile-io-matrix:top` | report | Ranks files by total IO call sites and lists the top ten with their bucket breakdown. |
| `profile-io-matrix:report` | report | Renders the file x (fs\|net\|sys) matrix with IO density per 100 lines, global totals, and documented scan caps (400 files, depth 8, 1MB/file). |

### `profile-sampling-loop`

Sampling Loop — An in-process sampling profiler harness: imports an entry module under a V8 CPU sampling loop with interval control, a time budget, and a guaranteed profiler stop, writing the raw profile and a summary artifact.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-sampling-loop:interval` | command | Profiler.setSamplingInterval honors --interval (microseconds, min 50us) and the value is recorded in .ta/profile-sample.json. |
| `profile-sampling-loop:stack-capture` | command | Profiler.stop yields the captured sample stream: the harness reports sample count, distinct stack count, and the top 8 frames by hits, and writes the raw profile for `ta prof`. |
| `profile-sampling-loop:safe-stop` | command | The profiler is stopped in a finally block (and the session disconnected) even when the entry throws during load, so the sampler never keeps running. |
| `profile-sampling-loop:budget` | command | --budget (default 2000ms) caps how long the harness waits for the entry to settle; on timeout or when the entry leaves loop-keeping handles, it stops sampling, writes artifacts, and exits explicitly. |

### `profile-startup-cost`

Startup Cost — Gate check measuring cold versus warm startup of the project entry under a pinned environment, reporting the warmup delta between the first spawn and the warm-median of the follow-up spawns.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-startup-cost:cold-run` | check | The first spawn of the resolved target (config entry, package main, or dist/cli.js) is timed as the cold run; its exit code is reported. |
| `profile-startup-cost:warm-run` | check | Four follow-up spawns of the same target are timed and aggregated into a warm median plus the individual readings. |
| `profile-startup-cost:delta` | check | cold minus warm-median is the warmup cost (page cache and first-touch work), warned when it exceeds startupDeltaWarnMs (default 150ms). |
| `profile-startup-cost:env-pin` | check | Child env is pinned (NODE_ENV=production, TZ=UTC, LANG=C.UTF-8, NODE_OPTIONS and NODE_COMPILE_CACHE dropped) and the applied pins are listed for comparability. |

### `profile-timeline`

Timeline — Renders the profiled run as an event timeline: time-bucketed sample bars per .cpuprof file, long-delta gap detection, and hot-function phase switch marks.

| feature | kind | what it does |
| --- | --- | --- |
| `profile-timeline:buckets` | report | Re-reads the raw .cpuprof sample stream and aggregates leaf self microseconds into 40 time buckets, reporting the dominant function of the three hottest buckets. |
| `profile-timeline:gaps` | report | Flags sample deltas beyond max(10x the median delta, 50ms) as gaps — long stalls such as GC, disk, or blocking syscalls — with duration and timestamp. |
| `profile-timeline:marks` | report | Marks bucket boundaries where the dominant hot function switches, rendering the phase change list (up to 8) for the run. |
| `profile-timeline:render` | report | Draws one unicode bar row per file (blocks scaled to the hottest bucket) with per-file span, plus skipped-file notes when a file has no sample stream. |

## pm (10 modules, 40 features)

### `pm-bun-adapter`

bun — Detects Bun lockfiles (binary bun.lockb or text bun.lock), parses bunfig.toml, bridges test scripts to `bun test`, and rewrites npx script commands to bunx via `ta bun` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-bun-adapter:lockfile-detect` | detector | Sniffs bun.lockb (binary, U+FFFD/NUL bytes) vs bun.lock (text JSONC) and reports the lockfile family with its byte size. |
| `pm-bun-adapter:bunfig-parse` | adapter | Parses bunfig.toml into section names and dotted `section.key = value` settings without a TOML dependency. |
| `pm-bun-adapter:test-bridge` | adapter | Maps the package.json test script (jest/vitest/mocha/node --test included) to the native `bun test` invocation. |
| `pm-bun-adapter:bunx-bridge` | transform | Rewrites every script command that shells out through npx into its bun-native `bunx` equivalent. |

### `pm-cargo-adapter`

cargo — Parses Cargo.toml manifests (inline-table dependencies, features, [[bench]] targets), plans cargo bench invocations, and records the rust side via `ta cargo` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-cargo-adapter:manifest-parse` | adapter | Parses [package], [dependencies]/[dev-dependencies] (string and inline-table forms incl. dotted sub-tables), [features], and [[bench]] targets. |
| `pm-cargo-adapter:features-map` | utility | Maps every [features] entry to its activation strings and flags cross-crate reach-ins like serde/derive. |
| `pm-cargo-adapter:bench-bridge` | adapter | Turns [[bench]] targets into cargo bench plans and flags benches still on the default libtest harness. |
| `pm-cargo-adapter:record-bridge` | generator | Writes the .ta/pm-cargo.json artifact (manifest, features, bench plans) so the pipeline can consume the rust side. |

### `pm-deno-adapter`

deno — Maps deno.json: import map with npm:/jsr: scheme classification, the tasks table, permissions as --allow/--deny flags, and npm specifier pins via `ta deno` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-deno-adapter:imports-map` | adapter | Parses the deno.json imports map and classifies every alias by scheme: npm:, jsr:, http(s):, file:, relative, or bare. |
| `pm-deno-adapter:tasks-map` | utility | Flattens the deno.json tasks table (string or {command, description} form) into runnable `deno task` command strings. |
| `pm-deno-adapter:permissions` | policy | Converts the permissions object into --allow-*/--deny-* flags and flags whole-scope allows and --allow-hrtime as risky. |
| `pm-deno-adapter:npm-specifiers` | detector | Extracts npm:/jsr: version pins from the import map and cross-checks them against package.json dependencies. |

### `pm-go-adapter`

go — Parses go.mod/go.sum, discovers *_test.go packages for the go test bridge, and maps Benchmark funcs to bench plans via `ta golang` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-go-adapter:module-detect` | detector | Parses go.mod for the module path and go directive with require (block and single-line), replace, and exclude directives. |
| `pm-go-adapter:test-bridge` | adapter | Bounded walk finds *_test.go packages (vendor/testdata skipped), counts Test funcs per package, and emits `go test ./pkg` plans. |
| `pm-go-adapter:bench-bridge` | adapter | Extracts Benchmark funcs from test files and maps each to a `go test -bench=<name> ./pkg` invocation. |
| `pm-go-adapter:version-pins` | policy | Counts go.sum pinned modules and cross-checks them against go.mod requires to flag orphaned or stale pins. |

### `pm-lockfile-drift`

Lockfile Drift — Cross-PM gate check that compares package.json against the detected lockfile, flags multi-lockfile conflicts, stale locks, and packageManager pin mismatches in `ta gate` / `ta ci`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-lockfile-drift:manifest-drift` | check | Compares package.json dependency ranges against npm lock root pins (with a semver-lite satisfier), pnpm root importer specifiers, or yarn v1 header names. |
| `pm-lockfile-drift:staleness` | check | Stats the lockfile and package.json mtimes and warns when the lock predates manifest changes. |
| `pm-lockfile-drift:multi-lockfile-audit` | check | Fails when two or more lockfiles (npm/pnpm/yarn/bun) coexist in the project root — one manager must win. |
| `pm-lockfile-drift:package-manager-policy` | policy | Enforces the packageManager pin: mismatching families warn, missing pins for a present lockfile suggest corepack-style pinning. |

### `pm-maven-adapter`

maven — Parses pom.xml (properties, dependencies, plugins, parent), pins the JDK, bridges exec-maven-plugin/surefire into mvn plans, and records the jvm side via `ta maven` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-maven-adapter:pom-parse` | adapter | Regex-extracts the artifact/parent coordinates, properties, dependency blocks, and plugin declarations from pom.xml without an XML dependency. |
| `pm-maven-adapter:exec-bridge` | adapter | Bridges exec-maven-plugin (with its mainClass) and surefire into concrete mvn command plans (exec:java / mvn test). |
| `pm-maven-adapter:jdk-pin` | policy | Resolves the JDK pin from java.version / maven.compiler.release / maven.compiler.source properties and warns when builds float. |
| `pm-maven-adapter:record-bridge` | generator | Writes the .ta/pm-maven.json artifact (coordinates, pins, dependencies, plans) so the pipeline can consume the jvm side. |

### `pm-npm-adapter`

npm — Parses package-lock.json v3, maps npm scripts with their pre/post lifecycle partners, resolves workspaces, and audits publish prep via `ta pm` and `ta analyze` findings.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-npm-adapter:lockfile-parse` | adapter | Reads lockfileVersion and the v3 packages map: package count, root "" dependency pins, and link:true workspace symlinks. |
| `pm-npm-adapter:scripts-map` | utility | Builds the package.json script map and flags every script whose pre*/post* lifecycle partners exist in npm's implicit chain. |
| `pm-npm-adapter:workspaces` | detector | Lists workspace package roots locked as relative (non node_modules) paths in the packages map. |
| `pm-npm-adapter:publish-prep` | analyzer | Audits publish readiness: private flag, files allowlist, prepublishOnly/prepack hooks, and repository field. |

### `pm-pnpm-adapter`

pnpm — Parses pnpm-lock.yaml without a YAML dependency, tracks workspace protocol specifiers, derives pnpm --filter plans, and audits .npmrc hoisting settings via `ta pnpm` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-pnpm-adapter:lockfile-parse` | adapter | Line-based extraction of lockfileVersion, root importer specifiers, importer paths, and packages/dev package counts from pnpm-lock.yaml. |
| `pm-pnpm-adapter:workspace-protocol` | detector | Classifies every root specifier pinned via workspace:, link:, or catalog: — the entries that never resolve from a registry. |
| `pm-pnpm-adapter:filter-plan` | generator | Derives one `pnpm --filter ./<workspace>... run test` plan per non-root importer (plus the root fallback) for recursive workspace runs. |
| `pm-pnpm-adapter:hoisting-notes` | policy | Reads .npmrc for node-linker=hoisted, shamefully-hoist, and public-hoist-pattern and explains the phantom-dependency consequences of each. |

### `pm-uv-adapter`

uv — Records the python side via uv: pyproject.toml parsing, .venv detection, requires-python pin checks against the venv interpreter, and the uv.lock package bridge via `ta uv` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-uv-adapter:pyproject-parse` | adapter | TOML-lite parse of pyproject.toml: [project] name/version/requires-python/dependencies plus [tool.uv] settings. |
| `pm-uv-adapter:venv-detect` | detector | Reads .venv/pyvenv.cfg for the interpreter version and home, reporting absence when no venv exists. |
| `pm-uv-adapter:version-pins` | policy | Compares requires-python floors (>=X.Y) against the venv interpreter version and reports a satisfy/violate verdict. |
| `pm-uv-adapter:record-bridge` | generator | Writes the .ta/pm-uv.json artifact (project, venv, pins, uv.lock table) so the pipeline can consume the python side. |

### `pm-yarn-adapter`

yarn — Parses classic yarn.lock blocks, detects Yarn Berry vs v1, reads package.json resolutions overrides, and checks Berry constraints via `ta yarn` and `ta analyze`.

| feature | kind | what it does |
| --- | --- | --- |
| `pm-yarn-adapter:v1-lockfile-parse` | adapter | Parses classic yarn.lock header blocks into name/range sets with version, resolved URL, integrity flag, and transitive dependencies. |
| `pm-yarn-adapter:berry-detect` | detector | Classifies the flavor as berry vs classic via .yarnrc.yml, a .yarn/ directory, and packageManager major >= 2 evidence. |
| `pm-yarn-adapter:resolutions` | policy | Reads the package.json resolutions map and flags each override that bypasses the declared dependency range. |
| `pm-yarn-adapter:constraints` | policy | Locates the Berry constraints source (.yarn/constraints.pro or yarn.config.cjs) and counts its active rule lines. |

## fw (16 modules, 64 features)

### `fw-astro-adapter`

Astro — Inventories Astro islands and framework components, validates frontmatter fences, audits client: directives, and enforces per-page island budgets.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-astro-adapter:islands` | detector | Counts client: hydration directives and framework component tags per .astro file and project-wide; zero-directive components are noted as server-only. |
| `fw-astro-adapter:frontmatter` | analyzer | Validates the --- fence pair and that frontmatter opens at line 1, flagging unclosed or misplaced fences. |
| `fw-astro-adapter:directives` | analyzer | Errors on unknown client: strategies, missing client:media query arguments, and notes bare client:only stubs. |
| `fw-astro-adapter:budgets` | policy | Warns when a page under pages/ ships more hydrated islands than the configured budget (default 5) and suggests lazier strategies. |

### `fw-edge-adapter`

Edge — Lints edge-runtime constraints: forbidden node: imports, Node-style request/response APIs, script size caps, and cold-start blocking top-level awaits.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-edge-adapter:constraints` | analyzer | Flags node: (and bare fs/path/child_process) imports plus Node API usage in middleware/_worker/_edge entries as edge-incompatible. |
| `fw-edge-adapter:request-mock` | analyzer | Detects Express-style req.socket/res.writeHead/Buffer usage and confirms web-standard Response/Request/fetch shapes for replay mocks. |
| `fw-edge-adapter:size-cap` | policy | Warns past 250KB and errors past 1MB per edge entry, mirroring deployment script limits. |
| `fw-edge-adapter:cold-start` | analyzer | Finds top-level awaits in edge entries that block every cold start, with lazy-load advice. |

### `fw-electron-adapter`

Electron — Classifies main/preload/renderer processes, guards the preload bridge, matches IPC channel shapes between processes, and audits packaging entries.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-electron-adapter:split` | detector | Classifies electron-referencing files into main/preload/renderer by directory hints and API usage, reporting the process inventory. |
| `fw-electron-adapter:preload-guard` | analyzer | Errors when the renderer imports electron, warns when preload never exposes contextBridge, and flags nodeIntegration/contextIsolation downgrades. |
| `fw-electron-adapter:ipc-shape` | analyzer | Extracts ipcMain.handle/on channels and ipcRenderer.invoke/send channels and warns on renderer-invoked channels with no main-side handler. |
| `fw-electron-adapter:packaging` | analyzer | Checks package.json main exists among scanned files and reports the electron packager (builder/forge) declared in devDependencies. |

### `fw-express-adapter`

Express — Maps Express middleware chains, route tables with duplicate detection, error-handler coverage, and sub-router mounts for ported servers.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-express-adapter:middleware` | analyzer | Inventories app/router.use() registrations and flags error middleware registered before the routes it should catch. |
| `fw-express-adapter:routes` | analyzer | Builds the method+path route table per file and warns on routes registered more than once across the project. |
| `fw-express-adapter:error-handlers` | analyzer | Detects 4-arity (err, req, res, next) handlers and warns when the project has none (unhandled async throws crash the process). |
| `fw-express-adapter:mounting` | analyzer | Extracts app.use(prefix, router) mounts, verifies each router is created via express.Router(), and reports the mount table. |

### `fw-fastify-adapter`

Fastify — Maps Fastify plugin registrations, route JSON schemas, lifecycle hooks and encapsulation (fastify-plugin vs scoped decorations) for ported servers.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-fastify-adapter:plugins` | analyzer | Inventories fastify.register() sites and fastify-plugin (fp) wrappers, flagging which files break encapsulation on purpose. |
| `fw-fastify-adapter:json-schema` | analyzer | Detects route option schemas and warns when a GET route declares a body schema that Fastify ignores. |
| `fw-fastify-adapter:hooks` | analyzer | Collects addHook() lifecycle names per file and errors on names outside the Fastify lifecycle (handlers that would never fire). |
| `fw-fastify-adapter:encapsulation` | analyzer | Flags decorate()/decorateRequest()/decorateReply() calls in non-fp plugin files whose scope stays private to that plugin context. |

### `fw-monorepo-adapter`

Monorepo — Builds the workspace package graph, runs per-package gates, tracks selective JS->TS swap progress per package, and detects dependency cycles.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-monorepo-adapter:graph` | analyzer | Discovers every non-root package.json, reads internal dependencies, and reports the workspace graph with edge counts. |
| `fw-monorepo-adapter:per-pkg` | analyzer | Gates each workspace package on a declared name and its own tsconfig.json for per-package typecheck runs. |
| `fw-monorepo-adapter:selective-swap` | report | Reports JS->TS port progress per package (remaining .js/.jsx counts) so packages can be swapped independently. |
| `fw-monorepo-adapter:cycles` | analyzer | DFS over the internal dependency graph errors on cycles with the full path and a suggested break-out package. |

### `fw-nestjs-adapter`

NestJS — Cross-checks NestJS constructor DI against module providers, inventories decorators, detects module import cycles, and audits guards for ported apps.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-nestjs-adapter:di` | analyzer | Extracts constructor-injected tokens and warns when no providers/controllers array in the project provides them (bootstrap would fail). |
| `fw-nestjs-adapter:decorators` | detector | Counts @Injectable/@Controller/@Module/@Inject/@Optional/@UseGuards/@Catch usage per project and reports the total injection surface. |
| `fw-nestjs-adapter:modules` | analyzer | Builds the @Module imports graph between exported classes and errors on cycles with the exact ring path. |
| `fw-nestjs-adapter:guards` | analyzer | Inventories @UseGuards usage, canActivate() implementations, and APP_GUARD global registrations (order-sensitive). |

### `fw-next-adapter`

Next.js — Maps app-router routes, splits edge/nodejs runtimes with node: import checks, audits next.config guards, and enforces segment casing for ported Next.js apps.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-next-adapter:router-map` | analyzer | Enumerates app/ page, layout, route-handler and error entries into a route map summary and enforces the client-component directive on error boundaries. |
| `fw-next-adapter:runtime-split` | analyzer | Reads export const runtime declarations and flags node: builtin imports inside edge runtime routes, middleware, and undeclared node-dependent routes. |
| `fw-next-adapter:config-guards` | analyzer | Audits next.config.* for output mode and experimental keys, warns on missing config, and checks the declared next major supports the app router. |
| `fw-next-adapter:casing` | analyzer | Errors on uppercase app-router segments and on conflicting dynamic param names at the same route level. |

### `fw-node-lib-adapter`

Node Lib — Enforces a plain Node library publish policy: exports-map shape, engines range, dual CJS/ESM conditions, and the @deprecated symbol surface.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-node-lib-adapter:exports-policy` | policy | Validates package.json exports keys (./ prefix), missing default and types conditions, and main/exports["."] drift. |
| `fw-node-lib-adapter:engines` | policy | Audits engines.node for exact-version pins, OR-composed ranges, and absence, with concrete publish advice. |
| `fw-node-lib-adapter:dual-publish` | policy | Checks import/require condition coverage against the package type and warns on require-only or import-only publication. |
| `fw-node-lib-adapter:deprecate` | analyzer | Counts @deprecated JSDoc markers per file and totals the deprecation surface that the TS port must preserve. |

### `fw-react-adapter`

React — Analyzes ported React units for Rules of Hooks violations, SSR-unsafe module-scope browser access, hydration traps, and remaining .jsx entry points.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-react-adapter:hook-rules` | analyzer | Brace-depth scan flags hook calls inside conditional/loop blocks, inline ternary/&& branches and nested functions (Rules of Hooks). |
| `fw-react-adapter:ssr-guard` | analyzer | Flags window/document/localStorage/navigator access at module top level in react-flavored files, since that code executes during server render. |
| `fw-react-adapter:hydration-trap` | analyzer | Flags Math.random()/Date.now()/new Date() in JSX-bearing files where server and client markup can diverge during hydration. |
| `fw-react-adapter:jsx-entry` | detector | Lists remaining .jsx entry points needing the .tsx rename (with allowJs advice) and cross-checks the react dependency declaration. |

### `fw-remix-adapter`

Remix — Maps Remix loaders/actions, audits forms, and flags React Router v7 bridge points (json(), unstable_* APIs, @remix-run package imports) in ported route modules.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-remix-adapter:loaders` | analyzer | Enumerates loader/clientLoader exports per route module and warns on useLoaderData without a loader export or without typed loaderData. |
| `fw-remix-adapter:actions` | analyzer | Enumerates action/clientAction exports and reports useActionData consumers relying on parent-route delegation. |
| `fw-remix-adapter:forms` | analyzer | Counts <Form> vs native <form> usage and warns when native forms lack action= (losing progressive enhancement). |
| `fw-remix-adapter:bridges` | analyzer | Flags json() helper usage, unstable_* APIs, and tallies @remix-run/* imports for the React Router v7 migration. |

### `fw-storybook-adapter`

Storybook — Treats CSF stories as a replay case corpus (argTypes audits, play()/Meta snapshot checks, .jsx port map) with seeded adversarial arg mutations.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-storybook-adapter:stories-to-cases` | corpus | registerCorpus generator re-reads .stories.* files at generate-time, extracts story args, and emits mutated replay inputs deterministic in the seeded rng. |
| `fw-storybook-adapter:argtypes` | analyzer | Validates argTypes control values against the Storybook control addon set and warns on unknown control types. |
| `fw-storybook-adapter:snapshots` | detector | Inventories play() interaction functions, satisfies Meta (typed CSF3) and legacy CSF2 default-export story files. |
| `fw-storybook-adapter:port-map` | analyzer | Flags .stories.jsx files needing the .tsx rename and untyped args blocks so story files track the component port. |

### `fw-svelte-adapter`

Svelte — Detects Svelte runes mode and legacy-mixing errors, maps store interop, checks compiler flags against lang="ts" SFCs, and lints common a11y traps.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-svelte-adapter:runes` | analyzer | Detects $state/$derived/$effect/$props/$bindable usage, pins via <svelte:options runes>, and errors when a file mixes runes with legacy $:/export let reactivity. |
| `fw-svelte-adapter:stores` | detector | Counts svelte/store factory calls (writable/readable/derived) and $store auto-subscriptions project-wide, excluding rune identifiers. |
| `fw-svelte-adapter:compiler-flags` | analyzer | Checks svelte.config.js for a preprocess step whenever SFCs carry <script lang="ts">, and reports compilerOptions presence. |
| `fw-svelte-adapter:a11y` | analyzer | Flags <img> without alt, onclick without a keyboard-event equivalent, and autofocus attributes — the same traps the Svelte compiler warns about. |

### `fw-turbo-adapter`

Turborepo — Parses turbo.json into a pipeline graph, audits cache keys (inputs/env), build outputs, and dependsOn task vs ^task semantics for ported monorepos.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-turbo-adapter:pipelines` | analyzer | Reads tasks (or legacy pipeline) with dependsOn edges and warns on edges pointing at tasks that do not exist in turbo.json. |
| `fw-turbo-adapter:cache-keys` | policy | Flags tasks with no inputs (whole-repo hashing) and reports which env vars are part of the cache key. |
| `fw-turbo-adapter:outputs` | policy | Warns on build-like tasks with no outputs (cache restores nothing) and notes lint/test tasks that over-declare outputs. |
| `fw-turbo-adapter:depends-on` | analyzer | Detects dependsOn entries mixing a task and its ^topological form, and reports the edge inventory. |

### `fw-vite-adapter`

Vite — Maps the Vite plugin pipeline (with enforce ordering), inventories custom plugin transform hooks, audits dev SSR settings, and cross-checks optimizeDeps against real imports.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-vite-adapter:plugins` | analyzer | Extracts the vite.config plugins array (factory names) and enforce: pre/post ordering, warning when vite is imported with no config present. |
| `fw-vite-adapter:transforms` | detector | Inventories project files that implement custom Vite plugins (name + transform/transformIndexHtml/load/configResolved hooks). |
| `fw-vite-adapter:dev-ssr` | analyzer | Reports the config ssr block (and noExternal entries) plus import.meta.env.SSR guard counts across the project. |
| `fw-vite-adapter:optimize-deps` | analyzer | Cross-checks optimizeDeps include/exclude lists against real import specifiers, flagging dead excludes and unmatched includes. |

### `fw-vue-adapter`

Vue — Parses Vue SFC blocks, flags reactivity caveats and SSR-unsafe setup code, and maps plugin registrations for ported Vue components.

| feature | kind | what it does |
| --- | --- | --- |
| `fw-vue-adapter:sfc-parse` | analyzer | Inventories <template>/<script>/<style> blocks per SFC, flags classic + setup script pairs and unclosed blocks the compiler would reject. |
| `fw-vue-adapter:reactivity` | analyzer | Flags defineProps() destructuring (lost reactivity) and direct props mutation inside <script setup>. |
| `fw-vue-adapter:ssr-guard` | analyzer | Flags window/document/localStorage usage at <script setup> scope outside onMounted — that code runs during server render. |
| `fw-vue-adapter:plugin-interop` | analyzer | Errors on `this.$…` in <script setup> (no instance this) and inventories app.use() plugin registrations project-wide. |

## ci (12 modules, 48 features)

### `ci-cache-policy`

Cache Policy — A gate check that computes deterministic CI cache keys (lockfile + package.json hash) with a restore-key prefix chain, and prunes stale .ta/cache entries.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-cache-policy:hash-inputs` | check | Hashes the detected package manager name, package.json text, and lockfile text with sha256; a missing lockfile downgrades the check to warn (non-reproducible installs). |
| `ci-cache-policy:key-emit` | utility | Emits the exact key ta-<pm>-<16 hex chars> and publishes it in the shared store as ci-cache-policy:cache-key for other ci modules. |
| `ci-cache-policy:restore-keys` | policy | Emits the fallback prefix chain [ta-<pm>-, ta-] — most-specific first — so a cold key can still restore the previous cache generation. |
| `ci-cache-policy:prune` | check | Scans <artifactsDir>/cache, deletes files untouched for more than 14 days, and reports bytes scanned plus entries pruned/kept. |

### `ci-detect-runner`

Detect Runner — A gate check that detects the current CI platform from env markers, derives a runner id, emits the platform’s annotation format, and masks secret-shaped env values before printing.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-detect-runner:env-probe` | detector | Probes nine env markers in a fixed order (GITHUB_ACTIONS, GITLAB_CI, CIRCLECI, BUILDKITE, DRONE, TF_BUILD, TEAMCITY_VERSION, JENKINS_URL, CI) and reports which one matched. |
| `ci-detect-runner:runner-id` | detector | Derives a platform-aware runner id — github:<RUNNER_NAME>/<ImageOSType>, gitlab:runner-<CI_RUNNER_ID>, or <ci>:<os.platform()> for everything else, including local runs. |
| `ci-detect-runner:annotate` | utility | Produces the detected platform’s annotation command — ::error for GitHub Actions, ##vso[task.logissue] for Azure Pipelines, echo for GitLab, plain text otherwise — and stores the probe result for other ci modules. |
| `ci-detect-runner:mask-secrets` | detector | Any env var whose NAME matches the secret pattern contributes its value to a mask set; occurrences of those values in this check’s summary/details are replaced with [masked:<NAME>] before printing — values are never printed raw. |

### `ci-dockerfile`

Dockerfile — Generates a multi-stage Dockerfile (ta ci-docker): deps → build → prune → runtime with BuildKit npm cache mounts, a production-only prune stage, and a nonroot distroless (or alpine) final image.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-dockerfile:multi-stage` | generator | Four named stages — deps, build, prune, runtime — keep the final image free of build tooling: node_modules and dist are copied through with COPY --from, never the full build context. |
| `ci-dockerfile:prune` | generator | The prune stage reinstalls with npm ci --omit=dev and runs npm cache clean --force, so devDependencies never reach the runtime layer. |
| `ci-dockerfile:distroless` | generator | The default runtime stage is gcr.io/distroless/nodejs<N> with USER nonroot; --runtime alpine swaps it for node:<N>-alpine with USER node. |
| `ci-dockerfile:cache-mount` | generator | Every RUN step mounts the BuildKit cache at /root/.npm (RUN --mount=type=cache), so npm downloads survive rebuilds and are wiped from the final image by the prune stage. |

### `ci-flake-quarantine`

Flake Quarantine — A gate check that detects flake-shaped replay failures, retries them against a persisted attempt budget, and quarantines persistent flakes with a full report.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-flake-quarantine:detect` | detector | Flags diff cases with status timeout, or error/divergent whose reason matches the flaky fingerprint regex (ECONNRESET, EAI_AGAIN, ENOTFOUND, EPIPE, aborted, SIGTERM, sporadic, flaky, retry). |
| `ci-flake-quarantine:retry` | policy | Every re-observed case increments its attempts counter in <artifactsDir>/quarantine.json against the ci.flakeRetries budget (default 3) — retries persist across runs instead of restarting. |
| `ci-flake-quarantine:quarantine` | policy | Once attempts reach the budget, the case flips to state quarantined; its id is published to the store (ci-flake-quarantine:quarantined) so other modules can exclude it from hard failures. |
| `ci-flake-quarantine:report` | report | Every run reports detected flakes, per-case attempt counts vs budget, the quarantined set, and the manifest path — the check degrades to a warn, never a hard gate failure. |

### `ci-github-actions`

GitHub Actions — Generates a GitHub Actions matrix workflow (ta ci-github) running the ta record → replay → diff → gate pipeline across an os × node strategy with lockfile-keyed npm caching, concurrency cancellation, and per-leg .ta/ artifact upload.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-github-actions:matrix` | command | Emits strategy.matrix over os × node with fail-fast: false, a max-parallel cap, and a windows-latest × oldest-node exclude leg. |
| `ci-github-actions:cache-keys` | command | actions/setup-node runs with cache: npm and cache-dependency-path pinned to package-lock.json, so the cache key derives from lockfile content. |
| `ci-github-actions:concurrency` | command | Workflow-level concurrency group ${{ github.workflow }}-${{ github.ref }} with cancel-in-progress: true kills superseded runs on the same ref. |
| `ci-github-actions:artifacts` | command | Each leg uploads .ta/ via actions/upload-artifact@v4 with a per-matrix-leg name, retention-days: 7, if-no-files-found: warn, and if: always() so evidence survives gate failures. |

### `ci-gitlab-ci`

GitLab CI — Generates a GitLab CI pipeline (ta ci-gitlab): record → verify → gate stages wired by needs, .ta/ artifacts with 1-week expiry, MR/default-branch/push-changes rules, and a shared .ta-base template pulled in through include: local:.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-gitlab-ci:stages` | command | Declares the record → verify → gate stages with three jobs wired by needs: replay/diff consume the recorded .ta/ artifacts and the gate consumes both upstream jobs. |
| `ci-gitlab-ci:artifacts` | command | Every job declares .ta/ artifacts with expire_in: 1 week; the gate job uploads with when: always so evidence survives a failing gate. |
| `ci-gitlab-ci:rules` | command | The .ta-base template carries rules for merge_request_event pipelines, the default branch, and push pipelines filtered by changes: on src/**, package.json, and the lockfile. |
| `ci-gitlab-ci:includes` | command | The main pipeline pulls .gitlab/ci/ta-templates.yml via include: local:; every job extends the hidden .ta-base job defined there, so image and rules live in exactly one place. |

### `ci-husky-hooks`

Husky Hooks — Generates husky hooks (ta ci-husky): a commit-msg gate enforcing Conventional Commits subjects and a strict pre-push ta gate, both inert under skip environments and lazy about a missing node_modules.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-husky-hooks:commit-msg` | hook | .husky/commit-msg delegates to .husky/ta-commit-msg.mjs, which validates the subject against the Conventional Commits pattern type(scope)!: summary (≤100 chars, Merge/Revert subjects allowed) and blocks the commit on mismatch. |
| `ci-husky-hooks:pre-push` | hook | .husky/pre-push execs `npx ta gate` bare, so a failing gate blocks the push — the exit code propagates through the hook. |
| `ci-husky-hooks:lazy-install` | policy | The pre-push hook checks for node_modules first: while dependencies are not installed it echoes a note and exits 0 rather than failing every push on a fresh clone. |
| `ci-husky-hooks:skip-env` | policy | Both hooks exit 0 immediately when HUSKY=0 (husky off), TA_HUSKY_SKIP=1 (per-run opt-out), or CI=1 (hooks never fight the CI runner). |

### `ci-matrix-strategy`

Matrix Strategy — A gate check that plans the OS × runtime × Node CI matrix from package.json engines and repo shape, recommending shard counts and a fail-fast policy.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-matrix-strategy:os-list` | policy | Resolves the os list from the ci.os config (comma string or array) with a ubuntu-latest default, and flags labels outside the known GitHub runner table. |
| `ci-matrix-strategy:runtimes` | detector | Detects runtimes from repo shape — node always, plus deno (deno.json/lock) and bun (bun.lockb/bunfig.toml) when their manifests exist — and counts their extra matrix legs. |
| `ci-matrix-strategy:shards` | policy | Applies the ci.shards count (default 2) to the planned legs and reports ceil(legs/shards) legs per shard. |
| `ci-matrix-strategy:fail-fast` | policy | Recommends strategy.fail-fast: false once the plan exceeds 4 legs, and flags plans above 24 legs as a cost explosion with a warn status. |

### `ci-npm-publish-guard`

Publish Guard — A pre-publish gate check verifying package.json files entries, exports/main targets, and the engines range, plus an `npm publish --dry-run` tarball sizing run.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-npm-publish-guard:files-check` | check | Verifies every entry of the package.json files array exists on disk; missing entries are hard failures, and a missing files field plus missing .npmignore is a warning about npm default inclusion. |
| `ci-npm-publish-guard:exports-check` | check | Walks the exports map (subpaths × conditions) or the main fallback, verifies every leaf target resolves on disk (with .js/.d.ts/index fallbacks), and warns on a missing "." entry or missing types coverage. |
| `ci-npm-publish-guard:engine-check` | policy | Validates engines.node as a comparator range (>=, >, <=, <, ~, ^, = followed by a version) and warns when the project ships without any engine pin at all. |
| `ci-npm-publish-guard:dry-run` | check | Spawns `npm publish --dry-run --json` (60s timeout, registry untouched) and reports the total tarball file count, flagging anything above the 200-file bloat threshold. |

### `ci-precommit`

Pre-commit — Generates a staged-gate pre-commit config (ta ci-precommit): a local ta-gate hook that fires only when matching files are staged and evaluates the staged snapshot, plus pinned remote fixer hooks, a fast TS-only mode, and pre-commit.ci skip flags.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-precommit:staged-only` | command | The ta-gate-staged hook binds to stages: [pre-commit] with a files filter, and pre-commit stashes unstaged changes while hooks run — the gate evaluates exactly the staged snapshot. |
| `ci-precommit:fast-mode` | command | --fast narrows the files filter to \.(ts\|tsx\|mts\|cts)$ so only TypeScript-source commits trigger the gate; the full filter also reacts to staged JS/JSON/YAML files. |
| `ci-precommit:skip-flags` | policy | --skip <ids> populates the ci.skip list (validated against the known hook ids) that pre-commit.ci remote runs honor to skip selected hooks. |
| `ci-precommit:remote-cache` | command | Includes the pre-commit-hooks repo pinned at rev v5.0.0 — environments are downloaded once per pinned rev and served from the local pre-commit cache on later runs. |

### `ci-release-flow`

Release Flow — Automates the release cut (ta release): semver bump, [Unreleased] changelog cut from conventional commits, annotated git tag, npm publish steps, and a written provenance record.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-release-flow:tag` | command | With --apply the flow runs `git tag -a v<next> -m "release <next>"`; a failing or absent git repo degrades to a logged manual instruction instead of crashing. |
| `ci-release-flow:changelog-cut` | command | Cuts the [Unreleased] section (or inserts a fresh section above the previous release) as [v<next>] with today’s date and up to 20 conventional-commit subjects from git log. |
| `ci-release-flow:publish-steps` | command | The written release plan orders the publish steps — npm version, changelog cut, tag, and `npm publish --provenance --access public` meant to run from CI with OIDC. |
| `ci-release-flow:provenance` | report | Writes <artifactsDir>/release-provenance.json with subject, git commit, tag name, a sha256 digest of the cut, and the npm provenance intent (--provenance requires npm ≥ 9.5 + CI OIDC). |

### `ci-sarif-upload`

SARIF Upload — A report section that emits <artifactsDir>/sarif-upload.json from gate/diff artifacts, filters note-level results, and renders the code-scanning upload step with annotations.

| feature | kind | what it does |
| --- | --- | --- |
| `ci-sarif-upload:sarif-emit` | report | Writes <artifactsDir>/sarif-upload.json — a SARIF 2.1.0 log with one run, tool.driver rules deduplicated by ruleId, and results mapped from failing checks and divergent replay cases. |
| `ci-sarif-upload:upload-hint` | report | Renders the exact code-scanning step — github/codeql-action/upload-sarif@v3 with sarif_file pointed at the emitted artifact — ready to paste into a workflow. |
| `ci-sarif-upload:level-filters` | policy | Only error/warning results reach the upload: skip-status checks map to SARIF note level and are filtered out; check severity drives error vs warning. |
| `ci-sarif-upload:annotations` | report | Renders per-check ::error/::warning workflow-command samples for the top failing checks plus counts, and shows the last `ta ci` gate snapshot captured from the ci:summary bus event. |

## docs (14 modules, 56 features)

### `docs-adr-store`

ADR Store — A tiny architecture-decision-record store in docs/adr/: numbered templates, an index listing, supersede links between records, and a validated status lifecycle chain.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-adr-store:template` | command | ta adr new "Title" picks the next free number, slugifies the title into the filename, and scaffolds metadata lines plus Context/Decision/Consequences sections. |
| `docs-adr-store:index` | command | ta adr list parses every docs/adr/ADR-*.md (h1 title, Status, Date) and renders a sorted index table plus a count line. |
| `docs-adr-store:supersede` | command | ta adr supersede <n> <m> verifies record m exists and that n is accepted or deprecated, then rewrites n's Status line to "Superseded by ADR-m". |
| `docs-adr-store:status` | policy | ta adr status validates lifecycle transitions (proposed -> accepted/rejected, accepted -> deprecated/superseded, deprecated -> superseded) and rejects anything else with the allowed list. |

### `docs-api-gen`

API Docs — Generates a markdown API reference from TSDoc comments in src/: YAML frontmatter, an anchor navigation sidebar, and per-export sections with parsed @-tags.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-api-gen:extract` | command | Pairs each doc comment with the exported declaration that follows it (function, class, interface, type, const, enum) across every src/**/*.ts file. |
| `docs-api-gen:render` | generator | Renders one section per export: quoted signature line, joined summary paragraph, @param bullets, @returns, @example, and @deprecated callouts. |
| `docs-api-gen:nav` | generator | A Navigation section lists every documented export as an anchor link (#name), grouped and sorted per source file. |
| `docs-api-gen:frontmatter` | generator | Emits an id/generated/exports YAML header so static site generators can consume the reference directly. |

### `docs-badge-gen`

Badge Gen — Generates endpoint-free static SVG badges for version, license, node engine, and custom labels into .ta/badges/, with a badges.md embed snippet that only references local files.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-badge-gen:flat-style` | generator | Each badge is a hand-built flat SVG: crisp two-tone rects (grey label, colored value) rounded by a clipPath, 11px Verdana text, 20px height. |
| `docs-badge-gen:colors` | utility | --color accepts named palette entries (ok, info, warn, fail, neutral, purple) or raw #rrggbb; invalid input falls back to info blue. |
| `docs-badge-gen:version` | command | The version badge defaults to package.json version (overridable with --version); license and node engine badges come from the same read, and a missing package.json exits 2 with a clear error. |
| `docs-badge-gen:endpoint-free` | generator | Every embed in badges.md references a local .ta/badges/<name>.svg path — READMEs render offline with no third-party badge service dependency. |

### `docs-changelog-gen`

Changelog — Builds a release-note changelog from conventional commits: grouped sections (breaking first), linkified commit shas, and a contributor tally, written to .ta/docs-changelog.md.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-changelog-gen:parse` | command | Parses type(scope)!: subject subjects from git log --no-merges with a pipe-delimited pretty format; non-conventional subjects fall into an Other Changes section. |
| `docs-changelog-gen:groups` | generator | Groups entries into Breaking Changes (the ! marker or `breaking` type), Features, Bug Fixes, Performance, Refactoring, Documentation, and Internal, each with a count. |
| `docs-changelog-gen:links` | utility | With --repo, every entry links its short sha to repo/commit/<full-sha>; without --repo the short sha is still shown as code text. |
| `docs-changelog-gen:contributors` | report | A contributors table tallies commits per unique author name (with email) sorted by count, capped at 15 rows. |

### `docs-compat-table`

Compat Table — Adds a runtime compatibility matrix to the report: node: builtins actually used by the codebase as columns, node 18/20/22/24 plus bun and deno as rows, graded cells with a legend, and a CSV export.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-compat-table:runtime-rows` | report | Six runtime rows — node 18, 20, 22, 24, bun, and deno — graded per builtin from a bundled support knowledge base. |
| `docs-compat-table:feature-cols` | report | Columns are the node: builtins the codebase really imports, counted live from src/ during report rendering and ranked by usage (top 12, overflow noted). |
| `docs-compat-table:legend` | report | A legend line explains every cell grade: ✓ full support, △ partial/experimental, ✗ unsupported, and ? for builtins outside the knowledge base. |
| `docs-compat-table:csv` | generator | The same matrix is re-rendered as a fenced csv block with ascii-safe grades (full/partial/none/unknown) for spreadsheets and diffs. |

### `docs-diagram-gen`

Diagram Gen — Adds four mermaid diagrams of the pipeline to the report — flowchart with parity counts, operator/CLI/registry sequence, case state machine, and a gantt-lite whose phase statuses reflect the artifacts actually produced.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-diagram-gen:flowchart` | generator | A top-down flowchart of the ta commands with this run's case count, replay count, and equal/divergent totals labeling the edges, ending at report/ci or the revert kill switch. |
| `docs-diagram-gen:sequence` | generator | An operator/CLI/registry/pipeline sequence diagram carrying live registry stats (modules, features) and the replayed/equal/divergent counts of the current run. |
| `docs-diagram-gen:state` | generator | A stateDiagram-v2 following one recorded case through replay into equal/divergent/errored terminals, with an investigated branch for tolerated divergences. |
| `docs-diagram-gen:gantt-lite` | report | A one-day-per-phase gantt anchored at the gate start date where each phase's done/active status is derived from whether that artifact was actually produced. |

### `docs-example-gen`

Example Gen — Verifies code examples by really running them: ta docs-examples executes every ta:verify-marked block in README/docs under the local Node binary and writes an index with embedded results.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-example-gen:verify-run` | command | Each marked block is written to .ta/examples/ and executed with spawnSync against process.execPath, 15s timeout, TS blocks using --experimental-strip-types on Node 22.6+. |
| `docs-example-gen:embed-results` | generator | Status, exit code, duration, trimmed stdout, and (on failure) the stderr note are embedded in the index next to the example source. |
| `docs-example-gen:index` | generator | A summary table lists every verified example with its source file and nearest heading, plus a pass/fail/skip count line in the command log. |
| `docs-example-gen:anchors` | generator | Stable ex-N-slug anchors (heading-derived, deduped by index) let other docs deep-link straight to a verified example. |

### `docs-faq-gen`

FAQ Gen — Builds a FAQ page from question-shaped headings in README/docs: a numbered catalog with stable anchors, keyword crosslinks between related questions, and per-entry search hints.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-faq-gen:catalog` | command | Headings ending in ? or starting with Q:/FAQ: across README.md and docs markdown are collected with their first two answer paragraphs into a summary table. |
| `docs-faq-gen:anchors` | generator | Every entry gets a faq-N-slug id derived from the question text, used by the catalog table and by crosslinks so ids survive regeneration. |
| `docs-faq-gen:links` | generator | Each entry links up to three related entries by shared stopword-filtered keywords, with the overlap count shown. |
| `docs-faq-gen:search-hints` | utility | Each entry prints its top keywords as a ready-to-run `ta features search ...` invocation for jumping from docs into the feature catalog. |

### `docs-feature-index`

Feature Index — Renders a searchable feature catalog into the report: every declared feature scanned live from src/modules, grouped by category with counts, permalink anchors, and an embedded JSON search index.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-feature-index:search` | generator | A compact module-to-feature-names JSON index is embedded in a details block, plus a pointer to the live `ta features search <query>` command for full-text search. |
| `docs-feature-index:filters` | report | Features are bucketed by their module folder (the contract category), each rendered as its own filterable subsection sorted alphabetically. |
| `docs-feature-index:group-by` | report | A category count table (plus a bold total row) is cross-checked against the live registry stats; drift between source scan and registry is reported inline. |
| `docs-feature-index:permalinks` | utility | Every entry carries a stable #f-<feature-id> anchor (colons exchanged for dashes) that survives regeneration and is reused by the catalog list. |

### `docs-glossary`

Glossary — Adds a glossary to the report: term definitions harvested from README/docs markdown, alphabetized with letter groups, usage links per term, and crosslinks between related definitions.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-glossary:terms` | report | Collects `- **Term**: definition` bullets and `### Term` headings under any `## Glossary` section across README.md and docs markdown; the first definition wins and duplicates are dropped. |
| `docs-glossary:defines` | report | Each term carries its definition text (trimmed to 240 chars for heading-style entries) and the source file it was harvested from. |
| `docs-glossary:links` | utility | Every term is matched (word-boundary, case-insensitive) against all scanned markdown to list up to five files where the term is actually used. |
| `docs-glossary:render` | report | Entries render alphabetically under A-Z letter headings with definition, usage links, and a see-also line for definitions that mention other glossary terms. |

### `docs-readme-score`

Readme Score — Lints README.md completeness in the gate: required sections, badges, and examples are weighted into a 0-100 score with pass/warn/fail thresholds and per-criterion details.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-readme-score:sections` | check | Checks for the title heading, an opening description paragraph, and install, usage/quickstart, license, and contributing sections (headings or links), each with evidence in the details. |
| `docs-readme-score:badges` | check | Counts image embeds (![alt](url)) in the README — endpoint-free local badges or hosted ones both count — and reports the count as evidence. |
| `docs-readme-score:examples` | check | Counts fenced code blocks (paired ``` markers) so a README without a single runnable-looking example loses the examples weight. |
| `docs-readme-score:score` | check | Nine weighted criteria sum to a 0-100 score: >= 80 passes, 50-79 warns, below 50 fails — severity warn, so the gate blocks only when configured to fail on it. |

### `docs-rss-changelog`

RSS Feed — Publishes the changelog as two static feeds: an Atom and an RSS 2.0 feed in .ta/ with version entries, content-stable sha1 guids, and correctly formatted dates.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-rss-changelog:atom` | generator | feed.atom.xml: feed id, updated stamps (ISO 8601), per-entry summary of the first three bullets, and full item content blocks. |
| `docs-rss-changelog:rss` | generator | feed.rss.xml: channel metadata (title, link, description, generator) and one item per version section of the changelog. |
| `docs-rss-changelog:dates` | utility | YYYY-MM-DD (or YYYY-MM) dates parsed from version headings; RSS items get RFC 822 pubDates via a name-table formatter, and unparseable dates fall back to the current time. |
| `docs-rss-changelog:guid` | generator | Every entry id is a tag: URI salted with the sha1 of version+items, so readers never see duplicate entries across regenerations (isPermaLink="false"). |

### `docs-ssg-site`

SSG Site — A tiny static site generator: renders README.md and docs markdown into .ta/site/ html pages with a shared layout, cross-page navigation, per-page tables of contents, and an index page.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-ssg-site:pages` | generator | Each markdown file becomes one html page via a built-in renderer covering headings (with anchors), paragraphs, bullet lists, escaped code fences, and inline code/bold/links — README.md becomes index.html. |
| `docs-ssg-site:layout` | generator | Every page is wrapped in one html5 layout: inline stylesheet, navigation bar linking all pages, page title, and a footer with the generation timestamp. |
| `docs-ssg-site:toc` | utility | A collapsible "On this page" table of contents lists every h2+ heading with a deep-link anchor generated from the heading text. |
| `docs-ssg-site:output` | command | ta site writes .ta/site/<slug>.html for each page plus site-index.html cataloging pages and section counts — plain files, openable offline with no server. |

### `docs-tutorial-gen`

Tutorial Gen — Verifies step-by-step tutorials by really running them: parses Step N sections with bash fences, executes each command under an allowlist with timeouts, evaluates file/output checkpoints, and renders a progress checklist.

| feature | kind | what it does |
| --- | --- | --- |
| `docs-tutorial-gen:steps` | command | Parses "## Step N: title" headings with their first bash/sh fence plus "- expect:" checkpoint list items from the tutorial markdown (explicit path or docs/TUTORIAL.md default). |
| `docs-tutorial-gen:verify` | policy | Each step command runs via spawnSync with a 60s timeout; executable allowlist (ta, node, npm, npx, ls, cat, echo, pwd, mkdir, git status/log/diff/show) with denylisted tokens (rm, sudo, redirects, pipes) skipped and reported instead of run. |
| `docs-tutorial-gen:checkpoints` | check | Per-step expectations — file existence (fs access) and output substrings (stdout+stderr) — are evaluated after the command and rendered as ✓/✗ lines. |
| `docs-tutorial-gen:progress` | report | A "Progress: N/M steps verified (P%)" header plus a status table and per-step sections with exit codes, durations, checkpoints, and output excerpts land in .ta/docs-tutorial.md. |
