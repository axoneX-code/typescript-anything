# typescript-anything — quickstart

Generated `ta quickstart` on 2026-11-22T17:47:36.087Z from the **live registry**: this build ships **425 modules** and **1725 features** across **24 categories**, plus 155 module-provided command(s). The numbers below are always accurate for the running binary — regenerate after adding modules.

## The five-step proof loop

```bash
ta init          # 1. write ta.config.json
ta record        # 2. capture runtime evidence from the ORIGINAL JS
ta port          # 3. port sources to TS behind reversible markers
ta replay        # 4. re-run every recorded case against the port
ta diff          # 5. compare outputs — parity proven when 0 divergences
ta gate          #    quality gate (parity, markers, size, typecheck)
ta revert        #    kill switch: byte-exact undo
```

## Core commands

| command | summary |
| --- | --- |
| `ta init` | Create ta.config.json with sensible defaults |
| `ta analyze` | Inventory the project (files, JS vs TS, exports, findings) |
| `ta record` | Record runtime evidence (cases.jsonl) from the ORIGINAL code |
| `ta port` | Port JS sources toward TS (evidence types + reversible markers) |
| `ta replay` | Re-run recorded cases against the PORTED code |
| `ta diff` | Compare original vs ported outputs — THE proof step |
| `ta gate` | Quality gate: parity + markers + size + typecheck + tests |
| `ta bench` | Benchmark original vs ported (p50/p95/p99 + memory) |
| `ta fuzz` | Adversarial input barrage from all corpora |
| `ta shadow` | Run both implementations live on the same inputs |
| `ta report` | Aggregate artifacts into REPORT.md / REPORT.html |
| `ta watch` | Watch sources and re-verify on change |
| `ta revert` | Kill switch: byte-exact undo of the port |
| `ta doctor` | Self-audit: environment, registry, codecs, diff sanity |
| `ta ci` | CI mode with GitHub annotations |
| `ta modules` | Inspect the module registry (list/count/info) |
| `ta features` | Inspect the feature catalog (list/count/search) |
| `ta version` | Print version |

## Module categories (live)

| category | modules | features |
| --- | --- | --- |
| codecs | 25 | 100 |
| record | 20 | 80 |
| diff | 16 | 64 |
| fuzz | 24 | 102 |
| gate | 24 | 96 |
| bench | 20 | 80 |
| port | 24 | 96 |
| runtime | 18 | 74 |
| adapters | 24 | 96 |
| watch | 20 | 89 |
| security | 24 | 96 |
| report | 22 | 89 |
| ai | 18 | 70 |
| mcp | 12 | 53 |
| kill | 14 | 56 |
| swap | 12 | 48 |
| state | 12 | 48 |
| observ | 14 | 59 |
| interop | 16 | 64 |
| profile | 14 | 57 |
| pm | 10 | 40 |
| fw | 16 | 64 |
| ci | 12 | 48 |
| docs | 14 | 56 |
| **total** | **425** | **1725** |

_Numbers pulled from the in-process registry at generation time — `ta modules count` and `ta features count` print the same values._
