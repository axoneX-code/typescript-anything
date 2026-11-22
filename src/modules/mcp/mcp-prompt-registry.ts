import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * mcp-prompt-registry — `ta mcp-prompt-registry` exposes the engine's prompt
 * templates as MCP prompts: a prompts/list-shaped catalog, prompts/get-shaped
 * responses ({messages:[{role,content}]}), {{arg}} rendering with required
 * argument enforcement, and a JSON-schema view of every prompt's arguments.
 * (Command name is mcp-prompt-registry, not mcp-prompts, because the report
 * category already serves `ta mcp-prompts`.)
 */

interface PromptArg { name: string; description: string; required: boolean }
interface McpPrompt { name: string; description: string; arguments: readonly PromptArg[]; template: string }

const PROMPTS: readonly McpPrompt[] = [
  {
    name: 'port-a-unit',
    description: 'Port one JavaScript unit to TypeScript strictly from recorded evidence, behind reversible markers.',
    arguments: [
      { name: 'file', description: 'Path of the original JavaScript source file.', required: true },
      { name: 'unit', description: 'The export name to port (function, class, or route label).', required: true },
      { name: 'cases', description: 'The recorded cases.jsonl rows for the unit (optional; engine reads .ta/cases.jsonl when absent).', required: false },
    ],
    template: [
      `Port {{unit}} in {{file}} to TypeScript using only recorded evidence.`,
      '1. Read every recorded case for {{unit}}; list observed parameter and return types position by position.',
      '2. Derive the narrowest types covering ALL observed cases; unions only where a second shape is proven.',
      '3. Emit the port wrapped in reversible markers (>>> / <<<) preserving the export surface, error identity, and side-effect order.{{cases}}',
      '4. Summarize the evidence behind each non-trivial type in one paragraph. Stop — touch nothing else.',
    ].join('\n'),
  },
  {
    name: 'interpret-divergence',
    description: 'Explain one divergent replay case in plain language and propose the minimal port fix.',
    arguments: [
      { name: 'case', description: 'The divergent case id from .ta/diff.json.', required: true },
      { name: 'reason', description: 'The recorded reason string (optional; engine reads the diff artifact when absent).', required: false },
    ],
    template: [
      'Explain case {{case}} of the parity diff.{{reason}}',
      'Classify the divergence: type mismatch, float drift, error identity change, throw/return split, or structural drift.',
      'Write one sentence: what diverged, why, and the smallest change that restores parity.',
      'Never propose editing cases.jsonl or tolerances — the record is ground truth. Finish with: ta replay && ta diff && ta gate.',
    ].join('\n'),
  },
  {
    name: 'plan-batch',
    description: 'Plan the next porting batch from the analysis inventory with a mode budget.',
    arguments: [
      { name: 'files', description: 'Comma-separated JS files to port in this batch.', required: true },
      { name: 'mode', description: 'Porting mode: types-only, skeleton, or full (optional; default types-only).', required: false },
    ],
    template: [
      'Plan a porting batch over: {{files}}.',
      'Mode: {{mode}} (default types-only when the argument is absent).',
      'Order the files by recorded-case count (highest first), pair each with its evidence file, and cap the batch at 8 files.',
      'Output a table: file | units | cases | risk note. No code yet — planning only.',
    ].join('\n'),
  },
];

interface Rendered { ok: boolean; text: string; missing: string[]; unknown: string[] }

/** Render a prompt template from arguments; enforces required args and rejects unknown ones. */
function renderPrompt(p: McpPrompt, args: Record<string, string>): Rendered {
  const declared = new Set(p.arguments.map((a) => a.name));
  const missing = p.arguments.filter((a) => a.required && !(a.name in args)).map((a) => a.name);
  const unknown = Object.keys(args).filter((k) => !declared.has(k));
  if (missing.length > 0 || unknown.length > 0) return { ok: false, text: '', missing, unknown };
  const text = p.template.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => (name in args ? args[name] : whole));
  return { ok: true, text, missing: [], unknown: [] };
}

/** JSON-schema view of a prompt's arguments (properties + required). */
function argsSchemaOf(p: McpPrompt): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const a of p.arguments) properties[a.name] = { type: 'string', description: a.description };
  return { type: 'object', properties, required: p.arguments.filter((a) => a.required).map((a) => a.name) };
}

const promptCommand: CommandSpec = {
  name: 'mcp-prompt-registry',
  summary: 'Print the MCP prompt library (port-a-unit, interpret-divergence, plan-batch): catalog, full bodies, rendering, and argument schemas.',
  usage: 'ta mcp-prompt-registry [--json] [--schema] [--get port-a-unit] [--args file=src/a.js,unit=slugify]',
  description: 'Lists the three prompts with argument specs; --json emits the prompts/list shape; --get renders one prompt into the prompts/get shape {description,arguments,messages:[{role,content:{type:\'text\'}}]}; --schema emits each prompt argument spec as a JSON schema object.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const argsFlag = typeof args.flags.args === 'string' ? args.flags.args : '';
    const callArgs: Record<string, string> = {};
    for (const pair of argsFlag.split(',').map((s) => s.trim()).filter(Boolean)) {
      const eq = pair.indexOf('=');
      if (eq > 0) callArgs[pair.slice(0, eq)] = pair.slice(eq + 1);
    }
    const getFlag = typeof args.flags.get === 'string' ? args.flags.get : null;
    if (getFlag !== null) {
      const p = PROMPTS.find((x) => x.name === getFlag) ?? null;
      if (p === null) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 9, error: { code: -32602, message: `unknown prompt: ${getFlag}`, data: { known: PROMPTS.map((x) => x.name) } } }, null, 2) + '\n');
        return 1;
      }
      const r = renderPrompt(p, callArgs);
      if (!r.ok) {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: 9, error: { code: -32602, message: 'invalid prompt arguments', data: { missing: r.missing, unknown: r.unknown } } }, null, 2) + '\n');
        ctx.log.error(`mcp-prompt-registry: prompt '${p.name}' — missing [${r.missing.join(', ')}] unknown [${r.unknown.join(', ')}]`);
        return 1;
      }
      process.stdout.write(JSON.stringify({
        description: p.description, arguments: p.arguments,
        messages: [{ role: 'user', content: { type: 'text', text: r.text } }],
      }, null, 2) + '\n');
      return 0;
    }
    if (args.flags.schema === true) {
      process.stdout.write(JSON.stringify({ prompts: PROMPTS.map((p) => ({ name: p.name, inputSchema: argsSchemaOf(p) })) }, null, 2) + '\n');
      return 0;
    }
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify({ prompts: PROMPTS.map(({ name, description, arguments: a }) => ({ name, description, arguments: a })) }, null, 2) + '\n');
      return 0;
    }
    ctx.log.table(PROMPTS.map((p) => ({ name: p.name, args: p.arguments.map((a) => `${a.name}${a.required ? '' : '?'}`).join(', '), chars: p.template.length })));
    for (const p of PROMPTS) {
      process.stdout.write(`\n## ${p.name}\n\n${p.description}\n\n${p.template}\n\n`);
    }
    process.stdout.write(`\n${PROMPTS.length} MCP prompts — get one with \`ta mcp-prompt-registry --get <name> --args k=v,...\`\n`);
    return 0;
  },
};

const m: Module = {
  id: 'mcp-prompt-registry',
  name: 'Prompt Registry',
  category: 'mcp',
  description: 'Exposes the engine\'s prompt templates as MCP prompts (ta mcp-prompt-registry): a prompts/list-shaped catalog, prompts/get-shaped rendering with message roles, {{arg}} substitution with required enforcement, and per-prompt argument JSON schemas.',
  keywords: ['mcp', 'prompts', 'templates', 'rendering', 'json-schema'],
  features: [
    { id: 'mcp-prompt-registry:prompt-list', name: 'Prompt list', description: 'The catalog prints as a table (name, arguments with ? marking optional, template size) or as the prompts/list JSON shape {prompts:[{name,description,arguments}]}.', kind: 'command' },
    { id: 'mcp-prompt-registry:prompt-get', name: 'Prompt get', description: '--get renders one prompt into the prompts/get shape {description, arguments, messages:[{role:\'user\', content:{type:\'text\',text}}]}; unknown names answer -32602 with the known list.', kind: 'command' },
    { id: 'mcp-prompt-registry:prompt-render', name: 'Prompt render', description: 'renderPrompt() substitutes {{arg}} template markers from k=v pairs; missing required arguments and unknown argument names both refuse with a -32602 frame listing them.', kind: 'utility' },
    { id: 'mcp-prompt-registry:args-schema', name: 'Args schema', description: '--schema emits each prompt\'s argument spec as a JSON schema object {type:\'object\', properties:{<name>:{type,description}}, required:[...]} for schema-check interop.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(promptCommand);
  },
};

export default m;
