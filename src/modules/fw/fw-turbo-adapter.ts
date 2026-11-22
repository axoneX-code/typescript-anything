import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-turbo-adapter — Turborepo pipeline graph and cache-key policy: parses
 * turbo.json (tasks or legacy pipeline), enumerates the task graph with
 * dependsOn edges and unknown-target warnings, audits cache keys (missing
 * inputs, hashed env vars), flags build tasks with no outputs, and calls out
 * dependsOn entries that mix task and topological (^task) forms.
 */

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asStrings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

async function readTurboJson(root: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(path.join(root, 'turbo.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const analyzer: Analyzer = {
  id: 'fw-turbo-adapter',
  name: 'Turborepo',
  description: 'Pipeline graph, cache-key policy, outputs audit and dependsOn semantics for turbo.json in ported monorepos.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const turbo = await readTurboJson(ctx.projectRoot);
    if (!turbo) return findings;
    const tasks = asRecord(turbo.tasks) ?? asRecord(turbo.pipeline);
    if (!tasks) {
      findings.push({
        analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'warn',
        message: 'pipelines: turbo.json has neither "tasks" nor legacy "pipeline" object — nothing to schedule',
      });
      return findings;
    }
    const taskNames = new Set(Object.keys(tasks));
    const buildish = /^(build|compile|bundle|dist|typecheck)/;
    const lintish = /^(lint|test|typecheck)/;
    let edgeCount = 0;
    const flatDeps: string[] = [];
    for (const [name, spec] of Object.entries(tasks)) {
      const rec = asRecord(spec);
      const dependsOn = asStrings(rec?.dependsOn);
      const outputs = asStrings(rec?.outputs);
      const inputs = asStrings(rec?.inputs);
      const env = asStrings(rec?.env);
      for (const dep of dependsOn) {
        edgeCount++;
        flatDeps.push(`${name} <- ${dep}`);
        if (/^\$\w/.test(dep)) continue;
        const target = dep.startsWith('^') ? dep.slice(1) : dep;
        if (!taskNames.has(target) && !target.includes('*')) {
          findings.push({
            analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'warn',
            message: `pipelines: task "${name}" depends on "${dep}" but no such task exists in turbo.json — the edge silently never runs`,
          });
        }
      }
      const plain = dependsOn.filter((d) => !d.startsWith('^') && !/^\$/.test(d));
      const topo = dependsOn.filter((d) => d.startsWith('^'));
      for (const t of topo) {
        if (plain.includes(t.slice(1))) {
          findings.push({
            analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'warn',
            message: `depends on: task "${name}" lists both "${t.slice(1)}" and "${t}" — the topological form already includes the same-package run; drop the duplicate`,
          });
        }
      }
      if (inputs.length === 0) {
        findings.push({
          analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'info',
          message: `cache keys: task "${name}" has no "inputs" — it hashes the whole repository (default inputs), so any file change busts the cache; scope inputs to the package glob`,
        });
      } else if (env.length > 0) {
        findings.push({
          analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'info',
          message: `cache keys: task "${name}" hashes env var(s) ${env.join(', ')} — every value change invalidates all cached artifacts`,
        });
      }
      if (buildish.test(name) && outputs.length === 0) {
        findings.push({
          analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'warn',
          message: `outputs: task "${name}" looks like a build task but declares no "outputs" — cache hits restore nothing and dependents rebuild anyway`,
        });
      }
      if (lintish.test(name) && outputs.length > 0) {
        findings.push({
          analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'info',
          message: `outputs: task "${name}" declares outputs ${outputs.join(', ')} — lint/test artifacts rarely need caching; empty outputs are cheaper`,
        });
      }
    }
    findings.push({
      analyzer: 'fw-turbo-adapter', file: 'turbo.json', severity: 'info',
      message: `pipelines: ${taskNames.size} task(s) (${[...taskNames].slice(0, 10).join(', ')}${taskNames.size > 10 ? ' …' : ''}) with ${edgeCount} dependsOn edge(s)${asRecord(turbo.tasks) ? '' : ' (legacy pipeline key)'}${flatDeps.length > 0 ? `; e.g. ${flatDeps.slice(0, 5).join(', ')}` : ''}`,
    });
    return findings;
  },
};

const m: Module = {
  id: 'fw-turbo-adapter',
  name: 'Turborepo',
  category: 'fw',
  description:
    'Parses turbo.json into a pipeline graph, audits cache keys (inputs/env), build outputs, and dependsOn task vs ^task semantics for ported monorepos.',
  keywords: ['turbo', 'turborepo', 'pipeline', 'cache', 'outputs'],
  features: [
    { id: 'fw-turbo-adapter:pipelines', name: 'Pipelines', description: 'Reads tasks (or legacy pipeline) with dependsOn edges and warns on edges pointing at tasks that do not exist in turbo.json.', kind: 'analyzer' },
    { id: 'fw-turbo-adapter:cache-keys', name: 'Cache keys', description: 'Flags tasks with no inputs (whole-repo hashing) and reports which env vars are part of the cache key.', kind: 'policy' },
    { id: 'fw-turbo-adapter:outputs', name: 'Outputs', description: 'Warns on build-like tasks with no outputs (cache restores nothing) and notes lint/test tasks that over-declare outputs.', kind: 'policy' },
    { id: 'fw-turbo-adapter:depends-on', name: 'Depends on', description: 'Detects dependsOn entries mixing a task and its ^topological form, and reports the edge inventory.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-turbo-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
