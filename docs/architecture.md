# How a port moves through typescript-anything

The original JavaScript function acts as the test oracle. Instead of asking whether a TypeScript rewrite *looks* right, `ta` saves what the original did, then asks the candidate the same questions. This is characterization testing: useful even when the original is poorly documented, but it preserves observed behavior, including bugs. The best fit is a callable export whose return value or thrown error captures what matters to its callers.

## Follow one case

| Stage | What actually happens | What crosses the process boundary |
| --- | --- | --- |
| `record` | Imports the original, selects named function exports, and calls them on seeded built-in and corpus inputs. A user-supplied harness can record domain-specific cases instead. | `.ta/cases.jsonl`: one row per distinct case ID, with the unit, encoded input, output or error, and call metadata. The ID hashes the unit name and canonical encoded input, **not** the implementation or expected result. |
| `port` | Starts with the JS text, adds a provenance header and editable input/output type aliases inferred from samples, and applies registered source transforms. It produces a starting point, not a typechecker-verified rewrite. | A `.ts` output and `.ta/port-manifest.json` mapping sources to outputs. |
| `replay` | Imports the candidate entry, looks up each unit by export name, decodes its recorded input, and calls it using the recorded argument convention. It does not regenerate the fuzz inputs. | `.ta/replay.jsonl`, keyed by the original case IDs. The entry must be importable by the running Node; on Node without native TS support, replay compiled JS or use a suitable loader. |
| `diff` | Joins expected and replayed rows by ID. Compares decoded outputs using the diff rules, or thrown errors by name and message. A missing replay row counts against parity. | `.ta/diff.json`: per-case status, mismatch path/reason, totals, and comparison options. |
| `gate` | Reads the saved artifacts and combines parity with marker, size, export, configured typecheck/test, and module checks. It does **not** replay edited code for you. | `.ta/gate.json`: inspect individual results, severities, and skips rather than just the exit code. |
| `revert` | By default, deletes the outputs listed in the port manifest. Single-file mode strips marked blocks instead. | The original JS normally never needed restoring. Edits made to a generated TS file are **not** backed up by this operation; preview it with `--dry-run`. |

The serializer (`src/codecs-core.ts`) is necessary because plain JSON changes JavaScript behavior: for example, `NaN` becomes `null` and `BigInt` cannot be stringified. Core tags, registered codecs, and reference paths represent values beyond JSON; configured depth, width, and string limits bound what gets recorded. On the comparison side (`src/compare.ts`), equality is policy-dependent: the default configuration allows relative float error and normalizes Unicode to NFC. A passing diff is not a claim of byte equality.

## Where to work in the tree

- **Start at `src/cli.ts`, not `src/main.ts`.** The three package binaries point to the same compiled CLI. It loads `ta.config.json`, builds the app, and dispatches a core command from `src/commands/` or a module-provided command. The older v2 engine remains in `src/main.ts` and flat files such as `src/record.ts`; its `.tsa/ports` workflow differs from the current `.ta` pipeline.
- **For a change to what a case means**, trace `src/types.ts` → `src/commands/record.ts` → `src/runner.ts` → `src/commands/replay.ts` → `src/commands/diff.ts`. `src/api.ts` is the separate public recording harness (`typescript-anything/api`); its synchronous `capture` does not await promises like the CLI runner does.
- **For an extension**, start with `src/registry.ts` and the [module contract](module-contract.md). `buildApp` takes a static index of modules, validates identifiers, calls `register`, and builds the serializer with the collected codecs. Modules can register checks, corpora, transforms, comparison rules, reporters, runtimes, commands, and analyzers, or subscribe to lifecycle events. For example, adding a corpus changes the recorder's input pool without changing the record command. The 1,725 features in the [catalog](FEATURES.md) are registry declarations, not 1,725 CLI commands or independent tests.
- **For a runnable specification**, start with `src/test/pipeline.test.ts`: it records a small library, generates TS, replays it, checks parity, and verifies that revert leaves the original unchanged. `src/test/registry.test.ts` addresses a different question: whether the catalog and extension points are wired up.

## How much to trust a green result

1. Inspect the corpus. Hundreds of generated calls can all exercise the same argument-validation branch. Add representative valid inputs and meaningful failures via a harness. External effects such as a database write are not established equivalent by comparing return values.
2. Re-run replay and diff after editing the port. Gate reads a saved diff, and its core parity check skips when `diff.json` is absent. Likewise, a case ID does not tell you whether the source implementation has changed since recording.
3. Check changes from **throwing to returning** explicitly. In this revision, replay copies the original case and removes `output` but not `error`. If the original threw and the port returns successfully, the replay row can retain the old error; diff then sees two matching errors and reports equality. Tests of that transition should assert the observed result, not just the diff exit code.
4. Run trusted code in an appropriate test environment. The default recorder and replayer import and invoke project code in-process. The promise timeout in `callUnit` is not a sandbox, does not interrupt synchronous work, and does not undo side effects.
