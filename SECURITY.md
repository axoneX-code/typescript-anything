# Security policy

## Supported versions

| version | supported |
| --- | --- |
| 3.0.x | ✅ |

## Reporting a vulnerability

Use GitHub's private vulnerability reporting on this repository.
Do **not** open a public issue containing secrets, tokens, or exploitable payloads.

## Built-in safeguards

typescript-anything ships with its own defense-in-depth, all runnable as checks:

- `security-secret-redact` — entropy + pattern scan (AWS keys, GitHub tokens, PEM blocks); never prints secret contents.
- `security-eval-quarantine` — flags `eval` / `new Function` sites for review.
- `security-prototype-harden` — flags `__proto__` assignment and merge-sink patterns.
- `security-supply-chain` — sha256 lockfile baseline; drift fails the gate.
- `unicode-trojan-source` — bidi-control scan of all sources.
- `record-redact-secrets` — recorded evidence is scrubbed before it hits disk.

The tool itself runs untrusted inputs by design (that is what differential testing *is*):
execution happens in-process under a per-call timeout, in a `vm` sandbox (`ta vm-run`),
or in spawned child processes — never with elevated privileges, never with shell-string
interpolation of recorded values.
