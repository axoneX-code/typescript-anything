---
description: Rewrite this app's logic in TypeScript, one verified unit at a time (typescript-anything)
argument-hint: "[command that runs the app]"
---

Use the typescript-anything skill to rewrite this project's logic in TypeScript, one verified unit at a time. The app runs with: $ARGUMENTS

If no command was given, run `tsa analyze .` (or `tsa scan .` for hotspots) and pick a unit that a representative workload actually exercises; only ask if it is truly unclear which unit matters.

Loop per unit: `tsa bridge --id <id> --module <file>` -> `tsa record <id>` -> write `.tsa/ports/<id>/port.ts` (follow its TASK.md) -> `tsa diff <id>` (iterate until N/N) -> `tsa bench <id>` -> `tsa gate <id>` -> `tsa evidence add <id> ...` -> `tsa enable <id>`. Prefer `tsa go <id>` for everything up to (not including) the enable.

Report the diff result (N/N recorded cases), the gate verdict, the speedup, the evidence backing it, and how to undo (`TSA_DISABLE=1` for one run, `TSA_UNIT_<ID>=1` for one unit, `tsa disable <id>` to restore the original byte-for-byte) at the end. Never enable an unverified port.
