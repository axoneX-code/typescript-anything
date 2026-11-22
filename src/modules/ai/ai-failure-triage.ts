import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * ai-failure-triage — classifies replay divergences from .ta/diff.json by
 * their most likely cause (keyword rules over the recorded reason), clusters
 * them per cause+unit, and attaches a remediation hint per class, reported
 * as analyzer findings.
 */

type CauseClass = 'shape-drift' | 'float-tolerance' | 'runtime-hang' | 'error-identity' | 'stack-drift' | 'output-divergence';

interface Cluster { key: string; cause: CauseClass; unit: string; cases: string[] }

const RULES: ReadonlyArray<readonly [CauseClass, RegExp]> = [
  ['shape-drift', /type |kind mismatch|shape|missing key|extra key/i],
  ['float-tolerance', /releps|float|relative eps|number mismatch/i],
  ['runtime-hang', /timeout|hang|timed out/i],
  ['error-identity', /error mismatch|threw|error identity|different error/i],
  ['stack-drift', /stack|fingerprint/i],
];

const HINTS: Record<CauseClass, string> = {
  'shape-drift': 'hint: re-record the unit and re-infer types — the JS and TS shapes disagree, a type edit is usually enough',
  'float-tolerance': 'hint: switch the diff profile to `float` (ta diff --profile float) or tighten the tolerance knob instead of editing code',
  'runtime-hang': 'hint: profile the TS port — a hang is a behavior change (O(n) → O(n²)), not a type problem',
  'error-identity': 'hint: compare the thrown error names/stack fingerprints; rewrap or preserve the original error in the TS port',
  'stack-drift': 'hint: stacks legitimately differ between JS and TS — record a stack fingerprint tolerance rule',
  'output-divergence': 'hint: inspect the first diverging path in the case; start with the smallest failing input',
};

function classify(reason: string): CauseClass {
  for (const [cause, re] of RULES) {
    if (re.test(reason)) return cause;
  }
  return 'output-divergence';
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readDivergentCases(diffFile: string): Promise<Array<{ id: string; unit: string; reason: string }>> {
  let doc: unknown;
  try {
    doc = JSON.parse(await fsp.readFile(diffFile, 'utf8'));
  } catch {
    return [];
  }
  if (!isPlainObject(doc)) return [];
  const rows = Array.isArray(doc['cases']) ? doc['cases'] : [];
  const out: Array<{ id: string; unit: string; reason: string }> = [];
  for (const r of rows) {
    if (!isPlainObject(r)) continue;
    const status = r['status'];
    if (status !== 'divergent' && status !== 'error' && status !== 'timeout') continue;
    out.push({
      id: typeof r['id'] === 'string' ? r['id'] : '?',
      unit: typeof r['unit'] === 'string' ? r['unit'] : '?',
      reason: typeof r['reason'] === 'string' ? r['reason'] : `status ${String(status)}`,
    });
  }
  return out;
}

function clusterCases(cases: Array<{ id: string; unit: string; reason: string }>): Map<string, Cluster> {
  const clusters = new Map<string, Cluster>();
  for (const c of cases) {
    const cause = classify(c.reason);
    const key = `${cause}|${c.unit}`;
    const cl = clusters.get(key) ?? { key, cause, unit: c.unit, cases: [] };
    cl.cases.push(c.id);
    clusters.set(key, cl);
  }
  return clusters;
}

const triageAnalyzer: Analyzer = {
  id: 'ai-failure-triage',
  name: 'Failure Triage',
  description: 'Classifies replay divergences by likely cause, clusters them per cause+unit, and attaches a remediation hint per class.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const diffFile = path.join(ctx.projectRoot, ctx.config.artifactsDir, 'diff.json');
    const cases = await readDivergentCases(diffFile);
    if (cases.length === 0) {
      return [{
        analyzer: 'ai-failure-triage',
        file: path.relative(ctx.projectRoot, diffFile),
        message: 'no divergent/error/timeout cases in .ta/diff.json — nothing to triage (run `ta replay` + `ta diff` to produce divergence evidence)',
        severity: 'info',
      }];
    }
    const clusters = clusterCases(cases);
    const byCause = new Map<CauseClass, number>();
    for (const cl of clusters.values()) {
      byCause.set(cl.cause, (byCause.get(cl.cause) ?? 0) + cl.cases.length);
    }
    const findings: Finding[] = [];
    const ranked = [...clusters.values()].sort((a, b) => b.cases.length - a.cases.length);
    for (const cl of ranked.slice(0, 30)) {
      findings.push({
        analyzer: 'ai-failure-triage',
        file: path.relative(ctx.projectRoot, diffFile),
        message: `${cl.cause} × ${cl.cases.length} case(s) on unit '${cl.unit}' (ids: ${cl.cases.slice(0, 5).join(', ')}${cl.cases.length > 5 ? ', …' : ''}) — ${HINTS[cl.cause]}`,
        severity: cl.cause === 'shape-drift' || cl.cause === 'error-identity' ? 'warn' : 'info',
      });
    }
    findings.push({
      analyzer: 'ai-failure-triage',
      file: path.relative(ctx.projectRoot, diffFile),
      message: `triaged ${cases.length} failing case(s) into ${clusters.size} cluster(s): ${[...byCause.entries()].map(([c, n]) => `${c}=${n}`).join(' ')}`,
      severity: 'info',
    });
    return findings;
  },
};

const m: Module = {
  id: 'ai-failure-triage',
  name: 'Failure Triage',
  category: 'ai',
  description:
    'Classifies replay divergences from the diff artifact by likely cause (shape drift, float tolerance, runtime hang, error identity, stack drift, output divergence), clusters them per unit, and hands out remediation hints.',
  keywords: ['triage', 'divergence', 'failure', 'cluster', 'classify'],
  features: [
    { id: 'ai-failure-triage:classify', name: 'Classify', description: 'Every divergent/error/timeout case reason is matched against keyword rules into one of six cause classes, with a documented fallback class.', kind: 'analyzer' },
    { id: 'ai-failure-triage:cluster', name: 'Cluster', description: 'Cases are clustered per cause+unit and ranked by size, so the biggest fixable group surfaces first (capped at 30 findings).', kind: 'utility' },
    { id: 'ai-failure-triage:hints', name: 'Hints', description: 'Each cause class carries a concrete remediation hint (profile switch, tolerance rule, error rewrap, smallest failing input) attached to every finding.', kind: 'utility' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(triageAnalyzer);
    } catch (err) {
      ctx.log.warn(`ai-failure-triage: analyzer registration failed: ${String(err)}`);
    }
  },
};

export default m;
