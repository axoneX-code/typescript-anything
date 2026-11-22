## Summary

What this PR does and why. One or two sentences.

## Type of change

- [ ] Bug fix (no behavior change expected — proof still green)
- [ ] New extension module(s) (`src/modules/**`)
- [ ] Engine change (`src/**` outside modules)
- [ ] Docs / CI only

## Checklist

- [ ] `npm run build` is clean (tsc strict, zero errors)
- [ ] `node --test dist/test/*.test.js` — all tests pass
- [ ] `node dist/cli.js doctor` — registry issues stay 0
- [ ] New modules follow [docs/module-contract.md](../blob/main/docs/module-contract.md): one file, 3–6 features, ids `<moduleId>:<kebab>`, real logic, `node:*` builtins only, `register(ctx)` never throws
- [ ] `node scripts/gen-module-index.mjs` run if modules were added (index is generated, never hand-edited)
- [ ] `node dist/cli.js features count` reflects the change; docs/FEATURES.md regenerated (`npm run features-doc`) if counts changed
- [ ] No new runtime dependencies (this package stays at zero)

## Evidence

Paste `ta doctor` / test output and, if you touched porting or diffing behavior, a record→replay→diff proof run.

```
<paste here>
```
