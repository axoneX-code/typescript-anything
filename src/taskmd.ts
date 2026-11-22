/** TASK.md builder: the handoff prompt given to the coding agent. */

import * as fs from "node:fs";
import { Meta } from "./util.js";

export interface SampleCall {
  fn: string;
  args: any[];
  result?: any;
  error?: string;
}

function clip(v: any, n = 110): string {
  let s: string;
  try {
    s = JSON.stringify(v);
  } catch {
    s = String(v);
  }
  if (s === undefined) s = "undefined";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

export function buildTaskMd(meta: Meta, samples: SampleCall[]): string {
  const src = meta.module && fs.existsSync(meta.module) ? fs.readFileSync(meta.module, "utf8") : "(original source unavailable)";
  const lang = meta.lang === "java" ? "java" : "js";
  const callLines = samples
    .slice(0, 8)
    .map((s) => `- \`${s.fn}(${s.args.map((a) => clip(a, 40)).join(", ")})\` → ${s.error ? `throws: ${clip(s.error, 60)}` : clip(s.result, 60)}`)
    .join("\n");

  const fns = (meta.functions ?? []).map((f) => f.name);

  return `# Port \`${meta.id}\` to TypeScript

You're in a port folder typescript-anything generated for this: \`${meta.id}\`.
Write \`${fns.join(", ")}\` in \`port.ts\` so it behaves **exactly** like the original below, and runs fast.
Only edit files in this folder. Don't touch the original project.

## The original${meta.module ? ` (${meta.module})` : ""}

\`\`\`${lang}
${src}
\`\`\`

## Real calls

typescript-anything recorded ${meta.recorded ?? 0} real calls${meta.lang === "java" ? " from the original Java implementation running on a JVM" : " while the original ran"}${samples.length ? ". A few:" : ":"}

${callLines || "(run `tsa record ${meta.id}` to fill this in)"}

## Rules

- Same result for every input, edge cases included: empty input, zero, negatives, NaN and Infinity, -0, non-ASCII text, very long input. \`tsa diff\` tests these too.
- Numbers are IEEE-754 doubles: exact only up to 2^53. Return a JS \`number\` when the value fits in ±(2^53 - 1), \`BigInt\` beyond (BigInt results are encoded as \`{"$bigint": "..."}\`).
- JS strings are UTF-16: \`.length\` and \`.charCodeAt\` count UTF-16 code units. Mind lone surrogates.
- Keep the same order of floating-point operations. The diff allows only the recorded float tolerance — never widen it to make a mismatch go away.
- Where the original throws, throw too (the diff only requires that both sides throw).
- Don't call the original from the port. No I/O, no globals, no nondeterminism in the port.
- Make it fast: fast paths for common cases, avoid needless allocation.
- Only edit \`port.ts\` in this folder.

## Check

Run \`npx tsa diff ${meta.id}\` — it replays every recorded call against your port.
`;
}
