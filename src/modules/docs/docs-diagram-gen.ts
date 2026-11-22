import type { Artifacts, Module, ReporterSection } from '../../types.js';

/**
 * docs-diagram-gen — a report section emitting four mermaid diagrams of the
 * verification pipeline, driven by the run's own artifacts: a flowchart of
 * the commands with case/parity counts on the edges, a sequence diagram of
 * the operator/CLI/registry/pipeline interaction, a state diagram of a
 * recorded case, and a gantt-lite view whose phase statuses come from which
 * artifacts the run actually produced.
 */

interface Counts {
  cases: number;
  replayed: number;
  total: number;
  equal: number;
  divergent: number;
  errors: number;
  checks: number;
  passed: boolean;
  hasGate: boolean;
  startedAt: string;
  modules: number;
  features: number;
}

function counts(ctx: { artifacts: Artifacts; stats: { modules: number; features: number } }): Counts {
  const a = ctx.artifacts;
  const asNum = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const diff = a.diff as Record<string, unknown> | undefined;
  const gate = a.gate as Record<string, unknown> | undefined;
  const cases = Array.isArray(a.cases) ? a.cases.length : 0;
  const replay = Array.isArray(a.replay) ? a.replay.length : 0;
  return {
    cases,
    replayed: replay || cases,
    total: asNum(diff?.total),
    equal: asNum(diff?.equal),
    divergent: asNum(diff?.divergent),
    errors: asNum(diff?.errors),
    checks: Array.isArray(gate?.checks) ? (gate?.checks as unknown[]).length : 0,
    passed: gate?.passed === true,
    hasGate: gate !== undefined,
    startedAt: typeof gate?.startedAt === 'string' ? String(gate.startedAt) : '',
    modules: ctx.stats.modules,
    features: ctx.stats.features,
  };
}

function flowchart(c: Counts): string {
  return [
    '```mermaid',
    'flowchart TD',
    '  analyze[ta analyze] --> record[ta record]',
    `  record -- "${c.cases} cases" --> port[ta port]`,
    '  port --> replay[ta replay]',
    `  replay -- "${c.replayed} replays" --> diff[ta diff]`,
    `  diff{ "${c.total} total: ${c.equal} equal" } --> gate{ta gate}`,
    c.hasGate ? `  gate -- "${c.passed ? 'PASSED' : 'FAILED'} (${c.checks} checks)" --> report[ta report]` : '  gate --> report[ta report]',
    '  gate -- failed --> revert[ta revert: kill switch]',
    '  report --> ci[ta ci: annotations]',
    '```',
  ].join('\n');
}

function sequence(c: Counts): string {
  const verdict = c.hasGate ? (c.passed ? 'gate PASSED' : 'gate FAILED') : 'gate pending';
  return [
    '```mermaid',
    'sequenceDiagram',
    '  participant U as operator',
    '  participant C as ta CLI',
    '  participant R as module registry',
    '  participant P as pipeline',
    '  U->>C: ta diff / ta gate',
    `  C->>R: load ${c.modules} modules (${c.features} features)`,
    '  R-->>C: codecs, checks, reporters, commands',
    '  C->>P: run verification',
    `  P->>P: replay ${c.replayed} recorded cases`,
    `  P-->>C: ${c.equal} equal / ${c.divergent} divergent / ${c.errors} errored`,
    `  C-->>U: ${verdict}`,
    '```',
  ].join('\n');
}

function state(c: Counts): string {
  return [
    '```mermaid',
    'stateDiagram-v2',
    `  [*] --> recorded: ${c.cases} recorded`,
    '  recorded --> replayed',
    `  replayed --> equal: ${c.equal}`,
    `  replayed --> divergent: ${c.divergent}`,
    `  replayed --> errored: ${c.errors}`,
    '  equal --> [*]',
    '  divergent --> investigated: explain + tolerate',
    '  investigated --> [*]',
    '  errored --> [*]',
    '```',
  ].join('\n');
}

/** Phase status is derived from which artifacts the run actually produced. */
function gantt(artifacts: Artifacts): string {
  const produced: Record<string, unknown> = {
    analysis: artifacts.analysis,
    cases: artifacts.cases,
    manifest: artifacts.manifest,
    replay: artifacts.replay,
    diff: artifacts.diff,
    gate: artifacts.gate,
  };
  const has = (k: string): boolean => produced[k] !== undefined;
  const gateStart = artifacts.gate?.startedAt;
  const start = typeof gateStart === 'string' && gateStart !== '' ? gateStart.slice(0, 10) : new Date().toISOString().slice(0, 10);
  const phases: Array<{ name: string; key: string | undefined; crit?: boolean }> = [
    { name: 'analyze', key: 'analysis' },
    { name: 'record', key: 'cases' },
    { name: 'port', key: 'manifest' },
    { name: 'replay', key: 'replay' },
    { name: 'diff', key: 'diff' },
    { name: 'gate', key: 'gate', crit: true },
    { name: 'report', key: undefined },
  ];
  const rows = phases.map((p) => `${p.name} :${has(p.key ?? '') || p.key === undefined ? 'done' : 'active'}${p.crit ? ', crit' : ''}, ${start}, 1d`);
  return [
    '```mermaid',
    'gantt',
    '  title Verification pipeline (one-day nominal spans anchored at the gate start date)',
    '  dateFormat YYYY-MM-DD',
    '  section proof loop',
    ...rows,
    '```',
  ].join('\n');
}

const diagramSection: ReporterSection = {
  id: 'docs-diagram-gen',
  title: 'Pipeline diagrams',
  order: 680,
  description: 'Four mermaid diagrams (flowchart, sequence, state, gantt-lite) of the verification pipeline, annotated with this run\'s counts.',
  render: async (rctx): Promise<string> => {
    try {
      const c = counts(rctx);
      const out: string[] = [];
      out.push('### Pipeline diagrams', '');
      out.push('_Rendered as mermaid sources; counts come from this run\'s artifacts (cases, diff, gate) and the live registry stats._', '');
      out.push('#### Flowchart — commands and parity counts', '', flowchart(c), '');
      out.push('#### Sequence — operator, CLI, registry, pipeline', '', sequence(c), '');
      out.push('#### State — life of a recorded case', '', state(c), '');
      out.push('#### Gantt-lite — phase status from produced artifacts', '', gantt(rctx.artifacts), '');
      if (c.total === 0 && c.cases === 0) {
        out.push('_No case/diff artifacts yet — diagrams render with zero counts until `ta record` and `ta diff` run._', '');
      }
      return out.join('\n');
    } catch (err) {
      return `_Pipeline diagrams unavailable: ${err instanceof Error ? err.message : String(err)}_\n`;
    }
  },
};

const m: Module = {
  id: 'docs-diagram-gen',
  name: 'Diagram Gen',
  category: 'docs',
  description: 'Adds four mermaid diagrams of the pipeline to the report — flowchart with parity counts, operator/CLI/registry sequence, case state machine, and a gantt-lite whose phase statuses reflect the artifacts actually produced.',
  keywords: ['mermaid', 'diagrams', 'flowchart', 'sequence', 'gantt'],
  features: [
    { id: 'docs-diagram-gen:flowchart', name: 'Flowchart', description: 'A top-down flowchart of the ta commands with this run\'s case count, replay count, and equal/divergent totals labeling the edges, ending at report/ci or the revert kill switch.', kind: 'generator' },
    { id: 'docs-diagram-gen:sequence', name: 'Sequence diagram', description: 'An operator/CLI/registry/pipeline sequence diagram carrying live registry stats (modules, features) and the replayed/equal/divergent counts of the current run.', kind: 'generator' },
    { id: 'docs-diagram-gen:state', name: 'Case state diagram', description: 'A stateDiagram-v2 following one recorded case through replay into equal/divergent/errored terminals, with an investigated branch for tolerated divergences.', kind: 'generator' },
    { id: 'docs-diagram-gen:gantt-lite', name: 'Gantt-lite', description: 'A one-day-per-phase gantt anchored at the gate start date where each phase\'s done/active status is derived from whether that artifact was actually produced.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(diagramSection);
    } catch {
      ctx.log.warn('docs-diagram-gen: reporter registration failed — skipping');
    }
  },
};

export default m;
