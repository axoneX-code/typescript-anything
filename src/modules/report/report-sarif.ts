import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson } from '../../util.js';

type GateFile = {
  passed?: boolean;
  checks?: Array<{ check: string; status: string; severity: string; summary: string; details?: string[] }>;
};
type DiffFile = {
  total?: number;
  divergent?: number;
  errors?: number;
  cases?: Array<{ id: string; unit: string; status: string; path?: string; reason?: string }>;
};

/** CheckResult.status/severity -> SARIF 2.1.0 level (error | warning | note | none). */
function levelFor(severity: string, status: string): string {
  if (status === 'skip') return 'note';
  if (status === 'pass') return 'none';
  return severity === 'error' ? 'error' : 'warning';
}

function diffLevel(status: string): string {
  if (status === 'divergent') return 'error';
  if (status === 'error' || status === 'timeout') return 'error';
  return 'none';
}

function ruleSlug(raw: string): string {
  const s = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'check';
}

function diffRuleFor(status: string, reason: string): string {
  const r = (reason || '').toLowerCase();
  if (r.startsWith('type ') || r.includes('kind mismatch')) return 'ta-diff/type-mismatch';
  if (r.includes('releps') || r.startsWith('number ')) return 'ta-diff/float-drift';
  if (r.startsWith('error ') || r.includes('error mismatch')) return 'ta-diff/error-identity';
  if (r.includes('threw')) return 'ta-diff/throw-split';
  return status === 'timeout' ? 'ta-diff/timeout' : 'ta-diff/output-divergence';
}

const sarifCommand: CommandSpec = {
  name: 'sarif',
  summary: 'Convert .ta/gate.json + .ta/diff.json into a SARIF 2.1.0 log at sarif.json.',
  description:
    'Builds a single-run SARIF 2.1.0 log: every failing/warning/skipped gate check and every divergent/error diff case becomes a result with a mapped level, message.text, ruleId, and a physicalLocation.artifactLocation pointing at the evidence artifact. Missing artifacts degrade to an empty (but valid) run.',
  usage: 'ta sarif [--out <file>]',
  run: async (args, ctx: CliContext) => {
    const gate = (await readJson(path.join(ctx.config.artifactsDir, 'gate.json'))) as GateFile | null;
    const diff = (await readJson(path.join(ctx.config.artifactsDir, 'diff.json'))) as DiffFile | null;
    const results: Array<Record<string, unknown>> = [];
    const rules: Array<Record<string, unknown>> = [];
    const seenRules = new Set<string>();

    const addRule = (ruleId: string, text: string): void => {
      if (seenRules.has(ruleId)) return;
      seenRules.add(ruleId);
      rules.push({ id: ruleId, shortDescription: { text } });
    };

    const gateUri = path.join(ctx.config.artifactsDir, 'gate.json').replaceAll('\\', '/');
    for (const c of gate?.checks ?? []) {
      if (c.status === 'pass') continue;
      const ruleId = `ta-gate/${ruleSlug(c.check)}`;
      const level = levelFor(c.severity, c.status);
      addRule(ruleId, `Gate check '${c.check}' reported ${c.status}`);
      const extra = (c.details ?? []).join('; ');
      results.push({
        ruleId,
        level,
        message: { text: extra ? `${c.summary} — ${extra}` : c.summary },
        locations: [{ physicalLocation: { artifactLocation: { uri: gateUri }, region: { snippet: { text: c.summary } } } }],
        partialFingerprints: { 'ta/gate-check': c.check },
      });
    }

    const diffUri = path.join(ctx.config.artifactsDir, 'diff.json').replaceAll('\\', '/');
    for (const c of diff?.cases ?? []) {
      if (c.status === 'equal') continue;
      const reason = c.reason ?? 'no reason recorded';
      const ruleId = diffRuleFor(c.status, reason);
      const level = diffLevel(c.status);
      addRule(ruleId, `Replay divergence class for status '${c.status}'`);
      const text =
        c.status === 'timeout'
          ? `Case ${c.id} (unit '${c.unit}') timed out during replay`
          : `Case ${c.id} (unit '${c.unit}') diverged at ${c.path ?? '$'} — ${reason}`;
      results.push({
        ruleId,
        level,
        message: { text },
        locations: [{ physicalLocation: { artifactLocation: { uri: diffUri } } }],
        partialFingerprints: { 'ta/case-id': c.id },
      });
    }

    const sarif = {
      $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
      version: '2.1.0',
      runs: [
        {
          tool: {
            driver: {
              name: 'typescript-anything',
              informationUri: 'https://github.com/axoneX-code/typescript-anything',
              version: '1.0.0',
              rules,
            },
          },
          invocations: [
            { executionSuccessful: (gate?.passed ?? true) && (diff?.divergent ?? 0) === 0 && (diff?.errors ?? 0) === 0 },
          ],
          results,
        },
      ],
    };

    const outFlag = typeof args.flags.out === 'string' ? String(args.flags.out) : null;
    const out = outFlag ? path.resolve(ctx.config.root, outFlag) : path.join(ctx.config.root, 'sarif.json');
    await writeJson(out, sarif);
    ctx.log.info(`sarif.json written (${results.length} results, ${rules.length} rules) — ${out}`);
    if (!gate) ctx.log.warn('no .ta/gate.json — gate results omitted; run `ta gate` first');
    if (!diff) ctx.log.warn('no .ta/diff.json — diff results omitted; run `ta diff` first');
    return 0;
  },
};

const m: Module = {
  id: 'report-sarif',
  name: 'SARIF Report',
  category: 'report',
  description: 'Converts gate and diff artifacts into a SARIF 2.1.0 JSON log suitable for GitHub code scanning upload.',
  keywords: ['sarif', 'static-analysis', 'json', 'report', 'code-scanning'],
  features: [
    { id: 'report-sarif:sarif-emit', name: 'SARIF emit', description: 'ta sarif writes a valid SARIF 2.1.0 document (version, $schema, one run with tool.driver and results) to sarif.json at the project root.', kind: 'command' },
    { id: 'report-sarif:level-map', name: 'Level mapping', description: 'Check severity/status and diff case status map onto SARIF levels: error→error, warn→warning, skip→note, pass/equal→omitted or none.', kind: 'utility' },
    { id: 'report-sarif:rule-ids', name: 'Rule ids', description: 'Each result carries a stable ruleId (ta-gate/<check-slug> or ta-diff/<class>) and the driver declares the deduplicated rules array.', kind: 'utility' },
    { id: 'report-sarif:artifact-location', name: 'Artifact location', description: 'Every result includes locations[].physicalLocation.artifactLocation.uri pointing at the evidence artifact (.ta/gate.json or .ta/diff.json).', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(sarifCommand);
  },
};

export default m;
