import type { CommandSpec, CliContext, Module } from '../../types.js';

interface McpPrompt {
  name: string;
  description: string;
  arguments: Array<{ name: string; description: string; required: boolean }>;
  template: string;
}

const PORT_A_UNIT = `You are porting one JavaScript unit to TypeScript inside the typescript-anything proof pipeline. Work strictly from evidence — never guess a type you have not seen a case for.

Input you will be given:
- the ORIGINAL source file and the unit (function/class/route) to port
- the recorded cases for that unit: .ta/cases.jsonl rows {id, unit, input, output?, error?, ts}

Procedure:
1. Read every recorded case for the unit. List the observed types of each parameter (position-by-position) and of the return value (or the thrown error).
2. Derive the narrowest types that cover ALL observed cases: unions only where a case proves a second shape (e.g. string | null only if null was actually returned).
3. Write the ported TypeScript:
   - Wrap every source transform in reversible markers:
     // >>> typescript-anything: <id> >>>  opens a block
     // <<< typescript-anything: <id> <<<   closes it
     Keep ids stable; never edit inside a block without re-emitting both markers.
   - Preserve the export surface exactly (names, kinds, default export).
   - Preserve observable behavior exactly: same argument handling, same error identity (name + message), same side effects in the same order.
   - No \`any\`, no \`as any\`, no \`@ts-ignore\`. No defensive rewrites.
4. Emit the ported unit and a one-paragraph summary of the evidence behind each non-trivial type.
5. Stop. Do NOT touch other units, tolerances, or recorded data.

Success means: a reviewer could run \`ta replay\`, \`ta diff\`, and \`ta gate\` and get green without loosening anything.`;

const INTERPRET_DIFF = `You are reading a .ta/diff.json produced by typescript-anything and must explain every divergence in plain language, then propose the minimal port fix.

For each case row {id, unit, status, path?, reason?}:
1. Classify the reason string:
   - "type X vs Y" or "kind mismatch" → the port returned a different TYPE; fix the return shape.
   - "number a vs b (relEps …)" → a float drifted beyond tolerance; check arithmetic order and coercion (e.g. summing before multiplying). Never loosen the epsilon.
   - "error X: \\"...\\" vs Y: \\"...\\"" or "error mismatch" → error identity changed; restore the exact name and message bytes.
   - "A threw, the other returned" → one side switched between throwing and returning; restore the original control flow.
   - "NaN !== NaN", "-0 vs +0" → numeric identity edge; preserve the original value bits.
   - array length / map size / set cardinality / key count → structural drift; realign the collection.
   - "failed diff rule '<id>'" → a registered tolerance rule rejected the pair; treat it as a real divergence and fix the port, not the rule.
2. Write one sentence per case: "Case <id> (unit <unit>): <plain-language explanation>. Fix: <smallest change that restores parity>."
3. Order the fixes by blast radius (identity/shape errors first, tolerance drift last).
4. Never propose editing cases.jsonl, tolerances, or the diff rules — the record is ground truth.

Finish with the exact sequence of commands to re-verify: ta replay && ta diff && ta gate.`;

const GREEN_THE_GATE = `The typescript-anything quality gate is red. Turn it green by fixing the port, never by weakening the gate.

Read .ta/gate.json. It has one check row per gate: {check, status, severity, summary, details}. Handle each failing check:

- diff parity: open .ta/diff.json and fix every divergent case (see the interpret-diff method) until divergent and errors are both 0.
- typecheck (strict): run tsc yourself; fix the reported file/line. Do not silence with any/as-any/@ts-ignore — type the value properly or narrow with evidence.
- marker integrity: unbalanced >>> / <<< markers must be re-emitted as a pair with one stable id per block; \`ta revert\` must restore the original bytes exactly.
- size ratio: ported file grew past the gate factor/slack — delete wrapper bloat, not types; if the types genuinely need the bytes, shrink the markers' surroundings instead.
- exports surface: re-align names/kinds/default with the original module; a renamed export is a behavioral change.
- tests: failing tests take priority over everything except diff parity — they usually point at the same root cause.

Rules of engagement:
1. Fix root causes in the port; the record (.ta/cases.jsonl) and the tolerances are ground truth and stay untouched.
2. One fix per cycle: edit → ta replay → ta diff → ta gate. Never batch speculative fixes.
3. If a check fails twice with the same summary, stop editing and read the check's details[] plus the raw recorded case before the next attempt.
4. Report green only when gate.json says passed=true — and say which checks you changed along the way.`;

const PROMPTS: McpPrompt[] = [
  {
    name: 'port-a-unit',
    description: 'Port exactly one JS unit to TypeScript from recorded evidence, behind reversible markers, with byte-exact behavioral parity.',
    arguments: [
      { name: 'file', description: 'Path of the original JavaScript source file.', required: true },
      { name: 'unit', description: 'The export name to port (function, class, or route label).', required: true },
      { name: 'cases', description: 'The recorded cases.jsonl rows for the unit (or a path to them).', required: false },
    ],
    template: PORT_A_UNIT,
  },
  {
    name: 'interpret-diff',
    description: 'Explain every divergence in .ta/diff.json in plain language and propose the minimal port fix for each.',
    arguments: [
      { name: 'diff', description: 'Contents of .ta/diff.json (or a path to it).', required: true },
    ],
    template: INTERPRET_DIFF,
  },
  {
    name: 'green-the-gate',
    description: 'Drive a red quality gate to green by fixing the port (never the gate): per-check remediation and re-verification discipline.',
    arguments: [
      { name: 'gate', description: 'Contents of .ta/gate.json (or a path to it).', required: true },
      { name: 'diff', description: 'Contents of .ta/diff.json when the diff check is failing.', required: false },
    ],
    template: GREEN_THE_GATE,
  },
];

const mcpPromptsCommand: CommandSpec = {
  name: 'mcp-prompts',
  summary: 'Print the MCP prompt library (port-a-unit, interpret-diff, green-the-gate) with full prompt bodies.',
  description:
    'Lists the three reusable prompts this engine would expose via prompts/list: port-a-unit (port one unit with evidence), interpret-diff (explain divergence classes and propose fixes), green-the-gate (per-check remediation discipline). Each entry includes its argument spec and the complete prompt text body.',
  usage: 'ta mcp-prompts [--json]',
  run: async (args, ctx: CliContext) => {
    if (args.flags.json === true) {
      process.stdout.write(
        JSON.stringify({ prompts: PROMPTS.map((p) => ({ ...p, template: p.template })) }, null, 2) + '\n',
      );
      return 0;
    }
    ctx.log.table(PROMPTS.map((p) => ({
      name: p.name,
      args: p.arguments.map((a) => `${a.name}${a.required ? '' : '?'}`).join(', '),
      chars: p.template.length,
    })));
    for (const p of PROMPTS) {
      process.stdout.write(`\n## ${p.name}\n\n${p.description}\n\n`);
      process.stdout.write(`arguments: ${p.arguments.map((a) => `${a.name}${a.required ? ' (required)' : ' (optional)'} — ${a.description}`).join('\n')}\n\n`);
      process.stdout.write('```text\n' + p.template + '\n```\n');
    }
    process.stdout.write(`\n${PROMPTS.length} MCP prompts ready — serve via \`ta mcp\`\n`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-prompts',
  name: 'MCP Prompts',
  category: 'report',
  description: 'Prints the MCP prompt library — port-a-unit, interpret-diff, green-the-gate — with argument specs and full embedded prompt bodies.',
  keywords: ['mcp', 'prompts', 'library', 'ai', 'porting', 'gate'],
  features: [
    { id: 'mcp-prompts:three-prompts', name: 'Three prompts', description: 'The library holds exactly three prompts, each with name, description, argument spec (name/description/required), and a complete text template — printable as a catalog table or JSON.', kind: 'command' },
    { id: 'mcp-prompts:port-a-unit-body', name: 'port-a-unit body', description: 'Full body: evidence-driven typing from cases.jsonl, reversible marker syntax (>>> / <<<), export-surface and error-identity preservation, no-any rule, and stop conditions.', kind: 'generator' },
    { id: 'mcp-prompts:interpret-diff-body', name: 'interpret-diff body', description: 'Full body: the reason-string classification table (type mismatch, relEps drift, error identity, throw split, NaN/-0, shape drift, failed diff rule) with one-sentence-per-case output format and a re-verify command sequence.', kind: 'generator' },
    { id: 'mcp-prompts:green-gate-body', name: 'green-the-gate body', description: 'Full body: per-check remediation (diff parity, typecheck strict, markers, size, exports, tests), record-is-ground-truth rule, one-fix-per-cycle discipline, and honest green reporting.', kind: 'generator' },
  ],
  register(ctx) {
    ctx.registerCommand(mcpPromptsCommand);
  },
};

export default m;
