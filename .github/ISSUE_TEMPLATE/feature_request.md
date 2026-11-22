---
name: Feature request
about: Propose a new module or capability
title: ''
labels: enhancement
assignees: ''
---

**Is your request about a new module?**

Most capabilities land as extension modules under `src/modules/<category>/`. Read [docs/module-contract.md](https://github.com/axoneX-code/typescript-anything/blob/main/docs/module-contract.md) first — every module is one file, declares 3–6 machine-countable features, plugs into a typed extension point (`registerCodec`, `registerCheck`, `registerCorpus`, `registerDiffRule`, `registerReporter`, `registerPortTransform`, `registerRuntime`, `registerCommand`, `registerAnalyzer`), and must ship real logic (no placeholders) with zero runtime dependencies.

**Problem it solves**

What can't you do today, or what feels like vibes where you want proof?

**Proposed solution**

- category (`codecs`, `record`, `diff`, `fuzz`, `gate`, `bench`, `port`, `runtime`, `adapters`, `watch`, `security`, `report`, `ai`, `mcp`, `kill`, `swap`, `state`, `observ`, `interop`, `profile`, `pm`, `fw`, `ci`, `docs`):
- module id (kebab-case):
- features it would declare (3–6):
- extension point(s) it registers:

**Alternatives considered**

Other modules that nearly cover it, or why a config option would not be enough.

**Scope check**

- [ ] It follows the module contract (one file, real logic, node:* builtins only)
- [ ] It keeps `ta doctor` green (no registry issues)
- [ ] It has tests or a self-check story
