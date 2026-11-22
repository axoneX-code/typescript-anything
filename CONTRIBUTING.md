# Contributing to typescript-anything

Thanks for helping make porting provable. Contributions of every size are welcome — especially **new modules**.

## Ground rules

1. **Zero runtime dependencies.** `node:*` builtins only. (This is asserted by a gate check.)
2. **Real logic only.** No `TODO`, no placeholders, no `throw new Error('not implemented')`. Every declared feature must be backed by code that runs.
3. **One module, one file**: `src/modules/<category>/<module-id>.ts`, default-exporting a `Module`.
4. **Feature ids are machine-verified**: 3–6 per module, each exactly `<moduleId>:<kebab>`, globally unique. `ta doctor` fails on violations.
5. **`register(ctx)` must be cheap** — no I/O, no spawning at registration time.
6. **Never modify originals**: transforms write marker-wrapped, byte-exact-reversible output.
7. **Relative imports end in `.js`** (NodeNext ESM).

## The module contract

Read [docs/module-contract.md](docs/module-contract.md) — it contains the full template, the typed extension points (`registerCodec`, `registerCheck`, `registerCorpus`, `registerDiffRule`, `registerReporter`, `registerPortTransform`, `registerRuntime`, `registerCommand`, `registerAnalyzer`, `on(event)`), and the self-verification steps.

## Workflow

```bash
git clone https://github.com/axoneX-code/typescript-anything && cd typescript-anything
npm install                     # typescript + @types/node, dev-only
# …write src/modules/<category>/<your-module>.ts
node scripts/gen-module-index.mjs   # regenerate the module index
npm test                        # must stay green (53 tests)
npm run doctor                  # registry issues must remain 0
node dist/cli.js features count # your features are now counted
```

PR checklist:

- [ ] `npm test` green, `ta doctor` all green
- [ ] New module ids unique, kebab-case, feature ids `<moduleId>:<kebab>`
- [ ] No new runtime dependencies
- [ ] `node scripts/gen-module-index.mjs` was run (index regenerated)
- [ ] Docs regenerated if you touched the catalog (`npm run features-doc`)

## Reporting bugs

Open an issue with: the command you ran, the exit code, the contents of `.ta/` artifacts (`diff.json`, `gate.json`, `doctor.json`), and node version. Reducible evidence (`ta shrink`) is gold.

## Security

See [SECURITY.md](SECURITY.md). Never open an issue containing a real secret — the scanners are designed to catch them.
