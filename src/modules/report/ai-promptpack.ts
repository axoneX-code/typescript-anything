import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, readJsonl, writeJson, atomicWrite, nowIso } from '../../util.js';

interface PromptFile { file: string; name: string; body: string }

function countCases(casesPath: string): Promise<number> {
  return readJsonl(casesPath).then((rows) => rows.filter((r) => (r as { unit?: string }).unit).length);
}

async function buildPrompts(ctx: CliContext): Promise<PromptFile[]> {
  const registry = ctx.app.registry;
  const modules = registry.modules.length;
  const features = registry.features.length;
  const codecs = registry.features.filter((f) => f.feature.kind === 'codec').length;
  const casesPath = path.join(ctx.config.artifactsDir, 'cases.jsonl');
  const cases = await countCases(casesPath);
  const gate = await readJson(path.join(ctx.config.artifactsDir, 'gate.json')) as { passed?: boolean } | null;
  const diff = await readJson(path.join(ctx.config.artifactsDir, 'diff.json')) as { total?: number; equal?: number; divergent?: number } | null;

  const recordSummary = [
    '# 01 — Reading the record (cases.jsonl)',
    '',
    `This project's record lives at \`${ctx.config.artifactsDir}/cases.jsonl\` and currently holds **${cases} case${cases === 1 ? '' : 's'}**.`,
    '',
    '- It is JSONL: one JSON object per line, oldest first. Never parse it as a single JSON document.',
    '- Each row: `{ id, unit, input, output?, error?, meta?, ts }`.',
    '  - `id` is stable across runs — use it when reporting which case you are reasoning about.',
    '  - `unit` names the exported function / route under test; group cases by `unit` when porting.',
    '  - `input` / `output` are codec-encoded values: non-plain values appear as `{ "$codec": "<id>", "v": <encoded> }`.',
    `- This build registers ${codecs} codec feature(s) across ${modules} modules / ${features} features, so expect typed arrays, Maps, Errors, BigInts and friends in encoded form — decode \`$codec\` wrappers before reasoning about the raw value.`,
    '- A row with `error` (name/message/stackFingerprint) means the ORIGINAL unit threw; the port must throw an error with the same identity, not return a sentinel.',
    '- Prefer sampling a handful of rows per unit (head, tail, and the largest `input` by JSON length) before writing types.',
    '',
    `_Context generated from the live registry: ${modules} modules, ${features} features._`,
  ].join('\n');

  const portContract = [
    '# 02 — Port contract (byte-exact expectations)',
    '',
    `You are porting units from JavaScript to TypeScript inside a proof-based pipeline. The contract is not "looks reasonable" — it is byte-exact behavioral parity:`,
    '',
    '1. **Replay parity**: for every recorded case, the ported unit must produce the same `output` (or the same `error` name and message fingerprint) when fed the decoded `input`.',
    `   Current diff state in this project: ${diff ? `${diff.equal ?? 0}/${diff.total ?? 0} cases equal, ${diff.divergent ?? 0} divergent` : 'no diff artifact yet — run `ta diff` after your first port'}.`,
    '2. **Markers**: every source transform must be wrapped in reversible markers:',
    '   - `// >>> typescript-anything: <id> >>>` opens a block, `// <<< typescript-anything: <id> <<<` closes it.',
    '   - Blocks must be balanced and nestable; `ta revert` strips them byte-exactly (CRLF included). Never edit inside a marker block without re-emitting both markers with the same id.',
    `3. **Gate**: \`ta gate\` must pass. ${gate ? `Current verdict: ${gate.passed ? 'PASSED' : 'FAILED'}.` : 'No gate artifact yet — run `ta gate` after porting.'} The gate checks diff parity, marker integrity, size ratio, export surface, and typecheck-strict. A warn-level check still fails the run under the default \`failOn\` set.`,
    '4. **Type honesty**: types come from evidence (observed inputs/outputs), not from optimism. Widen only when a recorded case proves the wider type.',
    '5. **No behavior changes**: no defensive rewrites, no re-ordering of observable side effects, no error message re-wording.',
    '',
    `_Registry context: ${modules} modules / ${features} features are watching the pipeline you plug into._`,
  ].join('\n');

  const verificationLoop = [
    '# 03 — The verification loop (diff / fix cycle)',
    '',
    'Work in short, verifiable cycles — never hand the user a port you have not replayed:',
    '',
    '1. **Port** one unit (or one file) wrapped in markers, following the port contract above.',
    '2. **Replay**: `ta replay` re-runs every recorded case against the ported code and writes .ta/replay.jsonl.',
    '3. **Diff**: `ta diff` compares original vs ported outputs case-by-case and writes .ta/diff.json with per-case `status` and a `reason` string.',
    '4. **Triage each divergence by its reason string**:',
    '   - `type X vs Y` — you returned a different TYPE; fix the return shape, not the tolerance.',
    '   - `number a vs b (relEps …)` — float drifted beyond tolerance; check arithmetic order and coercion, do NOT loosen eps.',
    '   - `error mismatch: …` or `error X: "..." vs …` — error identity changed; match name and message bytes.',
    '   - `X threw, the other returned` — a side switched between throwing and returning; restore the original control flow.',
    '   - array/map/set length or key-count reasons — shape drift; realign the structure.',
    '5. **Fix the port** (not the record, not the tolerances) and re-run steps 2-3 until `.ta/diff.json` shows 0 divergent and 0 errored.',
    '6. **Gate**: `ta gate` green, then `ta report` for the human-readable proof. Only then hand the result to the user.',
    '',
    `- Each loop iteration is cheap: this registry ships ${features} features (${modules} modules) including diff tolerance rules, so rely on the pipeline instead of eyeballing.`,
    '- If the same case fails twice in a row for the same reason, stop and read the recorded case raw (id + unit are in the diff row) before touching code again.',
    '',
    '_End of prompt pack._',
  ].join('\n');

  return [
    { file: '01-record-summary.md', name: 'Record summary reader', body: recordSummary },
    { file: '02-port-contract.md', name: 'Port contract', body: portContract },
    { file: '03-verification-loop.md', name: 'Verification loop', body: verificationLoop },
  ];
}

const promptsCommand: CommandSpec = {
  name: 'prompts',
  summary: 'Write .ta/prompts/ — a three-file LLM prompt pack for porting with this project\'s evidence.',
  description:
    'Emits 01-record-summary.md (how to read cases.jsonl), 02-port-contract.md (byte-exact expectations, markers, gates), and 03-verification-loop.md (diff/fix cycle), all contextualized with live registry counts and current gate/diff state. --format json writes a single .ta/prompts/pack.json instead of three markdown files.',
  usage: 'ta prompts [--format md|json]',
  run: async (args, ctx: CliContext) => {
    const format = typeof args.flags.format === 'string' && args.flags.format === 'json' ? 'json' : 'md';
    const prompts = await buildPrompts(ctx);
    if (format === 'json') {
      await writeJson(path.join(ctx.config.artifactsDir, 'prompts', 'pack.json'), {
        generatedAt: nowIso(),
        format,
        prompts: prompts.map((p) => ({ file: p.file, name: p.name, body: p.body })),
      });
      ctx.log.info('.ta/prompts/pack.json written (3 prompts, JSON bundle)');
      return 0;
    }
    for (const p of prompts) {
      await atomicWrite(path.join(ctx.config.artifactsDir, 'prompts', p.file), p.body + '\n');
    }
    ctx.log.info(`.ta/prompts/ written — ${prompts.map((p) => p.file).join(', ')} (contextualized from ${ctx.app.registry.modules.length} modules / ${ctx.app.registry.features.length} features)`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-promptpack',
  name: 'AI Prompt Pack',
  category: 'report',
  description: 'Generates the three-prompt LLM pack (record reader, port contract, verification loop) contextualized with live registry counts and current artifact state.',
  keywords: ['ai', 'llm', 'prompts', 'agent', 'porting', 'evidence'],
  features: [
    { id: 'ai-promptpack:prompt-emit', name: 'Prompt emit', description: 'ta prompts writes the pack under .ta/prompts/ atomically (one file per prompt, UTF-8 with trailing newline).', kind: 'command' },
    { id: 'ai-promptpack:three-prompts', name: 'Three prompts', description: '01-record-summary.md (reading cases.jsonl: JSONL shape, $codec wrapping, error rows, sampling advice), 02-port-contract.md (byte-exact expectations, marker syntax, gate), 03-verification-loop.md (replay → diff → triage by reason string → fix).', kind: 'generator' },
    { id: 'ai-promptpack:registry-contextual', name: 'Registry contextual', description: 'Bodies embed live numbers: recorded case count, module/feature/codec counts, and current gate verdict + diff equal/divergent state read from .ta artifacts.', kind: 'generator' },
    { id: 'ai-promptpack:json-or-md', name: 'JSON or MD', description: '--format md writes three markdown files; --format json writes one .ta/prompts/pack.json bundle with {generatedAt, prompts:[{file,name,body}]}.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(promptsCommand);
  },
};

export default m;
