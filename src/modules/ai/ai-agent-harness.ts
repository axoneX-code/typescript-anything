import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-agent-harness — `ta agents` builds one token-budgeted task envelope per
 * recorded unit (from .ta/cases.jsonl) into .ta/agent-tasks.jsonl, each
 * carrying a machine-checkable output contract. An on('port:after') verify
 * hook then reads .ta/port-manifest.json and verifies every ported file
 * against that contract (marker balance + type evidence) and records the
 * verdict artifact .ta/agent-verify.json.
 */

interface UnitStat { unit: string; cases: number; errors: number; bytes: number }
interface Envelope {
  id: string;
  unit: string;
  mode: 'port';
  createdAt: string;
  evidenceCases: number;
  budgetTokens: number;
  outputContract: { requireMarkers: string[]; requireTypeEvidence: boolean; maxOutTokens: number };
}

const DEFAULT_BUDGET = 12_000;
const MAX_BUDGET = 120_000;
const BEGIN_MARK = '// >>> typescript-anything: ';
const END_MARK = '// <<< typescript-anything: ';

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4) + Math.ceil(text.split('\n').length / 8);
}

async function readJsonl(file: string): Promise<Array<Record<string, unknown>>> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      const parsed: unknown = JSON.parse(t);
      if (isPlainObject(parsed)) rows.push(parsed);
    } catch {
      // malformed rows are skipped — the harness works with what parses
    }
  }
  return rows;
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function unitStats(casesFile: string): Promise<UnitStat[]> {
  const rows = await readJsonl(casesFile);
  const map = new Map<string, UnitStat>();
  for (const row of rows) {
    const unit = row['unit'];
    if (typeof unit !== 'string') continue;
    const s = map.get(unit) ?? { unit, cases: 0, errors: 0, bytes: 0 };
    s.cases++;
    if (row['error'] !== undefined) s.errors++;
    s.bytes += JSON.stringify(row)?.length ?? 0;
    map.set(unit, s);
  }
  return [...map.values()];
}

const agentsCommand: CommandSpec = {
  name: 'agents',
  summary: 'Build token-budgeted task envelopes per recorded unit into .ta/agent-tasks.jsonl (agent porting harness).',
  description:
    'Groups recorded cases by unit and emits one port task envelope per unit: evidence-scaled token budget (hard-capped), evidence counts, and an output contract that the port:after verify hook enforces (marker balance + type evidence).',
  usage: 'ta agents [--unit <name>] [--budget <tokens>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const casesFile = path.join(ctx.config.artifactsDir, 'cases.jsonl');
    const stats = await unitStats(casesFile);
    if (stats.length === 0) {
      ctx.log.error(`no recorded cases at ${casesFile} — run \`ta record\` before building agent tasks`);
      return 2;
    }
    const unitFilter = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;
    const budgetFlag = Number(args.flags.budget);
    const baseBudget = Number.isFinite(budgetFlag) && budgetFlag > 0
      ? Math.min(budgetFlag, MAX_BUDGET)
      : DEFAULT_BUDGET;
    const envelopes: Envelope[] = [];
    for (const s of stats) {
      if (unitFilter !== null && s.unit !== unitFilter) continue;
      const evidenceTokens = estimateTokens(String(s.bytes));
      const budgetTokens = Math.max(500, Math.min(baseBudget, evidenceTokens * 3 + 1_000));
      envelopes.push({
        id: `task-${s.unit.replace(/[^A-Za-z0-9]+/g, '-')}-${s.cases}c`,
        unit: s.unit,
        mode: 'port',
        createdAt: new Date().toISOString(),
        evidenceCases: s.cases,
        budgetTokens,
        outputContract: { requireMarkers: ['port:types'], requireTypeEvidence: true, maxOutTokens: budgetTokens },
      });
    }
    const outFile = path.join(ctx.config.artifactsDir, 'agent-tasks.jsonl');
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    await fsp.writeFile(outFile, envelopes.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    ctx.log.table(envelopes.slice(0, 20).map((e) => ({ unit: e.unit, cases: String(e.evidenceCases), budget: String(e.budgetTokens) })));
    ctx.log.info(`agents: ${envelopes.length} task envelope(s) with output contracts -> ${outFile}`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-agent-harness',
  name: 'Agent Harness',
  category: 'ai',
  description:
    'Builds token-budgeted port task envelopes per recorded unit (ta agents) and verifies ported output against each envelope contract after every `ta port` run, recording a verdict artifact.',
  keywords: ['agent', 'envelope', 'budget', 'port', 'verify', 'harness'],
  features: [
    { id: 'ai-agent-harness:task-envelopes', name: 'Task envelopes', description: 'ta agents groups cases.jsonl by unit and writes one machine-readable port envelope (id, unit, createdAt, evidence counts) per unit into .ta/agent-tasks.jsonl.', kind: 'command' },
    { id: 'ai-agent-harness:token-budgets', name: 'Token budgets', description: 'Each envelope carries an evidence-scaled, hard-capped token budget (base from --budget or 12k default, max 120k) used as maxOutTokens for the agent.', kind: 'command' },
    { id: 'ai-agent-harness:output-contract', name: 'Output contract', description: 'Every envelope declares requireMarkers (port:types) and requireTypeEvidence so the agent output is checkable, not vibes.', kind: 'command' },
    { id: 'ai-agent-harness:verify-hook', name: 'Verify hook', description: 'on(port:after) reads .ta/port-manifest.json, checks each ported file for balanced >>>/<<< markers, a port:types marker, and real type annotations, then writes the .ta/agent-verify.json verdict.', kind: 'hook' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(agentsCommand);
    } catch (err) {
      ctx.log.warn(`ai-agent-harness: command registration failed: ${String(err)}`);
    }
    ctx.on('port:after', async (payload: unknown) => {
      try {
        const filesPorted = isPlainObject(payload) && typeof payload['files'] === 'number' ? payload['files'] : 0;
        const manifest = await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'));
        const rows = manifest !== null && Array.isArray(manifest['files']) ? (manifest['files'] as unknown[]) : [];
        const verdicts: Array<{ out: string; verdict: string; markers: string; typeEvidence: string }> = [];
        for (const row of rows) {
          if (!isPlainObject(row) || typeof row['out'] !== 'string') continue;
          const rel = row['out'];
          let text: string;
          try {
            text = await fsp.readFile(path.join(ctx.config.root, rel), 'utf8');
          } catch {
            verdicts.push({ out: rel, verdict: 'unreadable-output', markers: 'n/a', typeEvidence: 'n/a' });
            continue;
          }
          const begins = text.split(BEGIN_MARK).length - 1;
          const ends = text.split(END_MARK).length - 1;
          const hasTypesMarker = text.includes(BEGIN_MARK + 'port:types');
          const typeEvidence = /\binterface\s+[A-Za-z_$]|^export\s+type\s+\w+|\):\s*[A-Za-z_$][\w$<>\[\]| ]*\s*[={;]/m.test(text);
          let verdict = 'ok';
          if (begins !== ends || begins === 0) verdict = 'unbalanced-markers';
          else if (!hasTypesMarker || !typeEvidence) verdict = 'missing-type-evidence';
          verdicts.push({ out: rel, verdict, markers: `${begins}/${ends}`, typeEvidence: typeEvidence ? 'yes' : 'no' });
        }
        const bad = verdicts.filter((v) => v.verdict !== 'ok');
        const doc = {
          generatedAt: new Date().toISOString(),
          filesPorted,
          checked: verdicts.length,
          passed: verdicts.length - bad.length,
          verdict: bad.length === 0 ? 'pass' : 'fail',
          verdicts,
        };
        const outFile = path.join(ctx.config.artifactsDir, 'agent-verify.json');
        await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
        await fsp.writeFile(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
        if (bad.length === 0) {
          ctx.log.info(`agent-harness: verify hook passed for ${verdicts.length} ported file(s) -> ${outFile}`);
        } else {
          ctx.log.warn(`agent-harness: ${bad.length}/${verdicts.length} ported file(s) violate the output contract -> ${outFile}`);
        }
      } catch (err) {
        ctx.log.warn(`ai-agent-harness: verify hook failed: ${String(err)}`);
      }
    });
  },
};

export default m;
