import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, isPlainObject, nowIso, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

interface TaskNode {
  name: string;
  dependsOn: string[];
  outputs: string[];
}

/** turbo.json v1 "pipeline" and v2 "tasks" containers, both supported. */
function readTasks(turbo: Record<string, unknown> | null): TaskNode[] {
  if (turbo === null) return [];
  const containerKey = isPlainObject(turbo.pipeline) ? 'pipeline' : isPlainObject(turbo.tasks) ? 'tasks' : null;
  if (containerKey === null) return [];
  const container = turbo[containerKey] as Record<string, unknown>;
  const tasks: TaskNode[] = [];
  for (const [name, body] of Object.entries(container)) {
    if (!isPlainObject(body)) continue;
    const deps = Array.isArray(body.dependsOn)
      ? body.dependsOn.filter((d): d is string => typeof d === 'string')
      : typeof body.dependsOn === 'string'
        ? [body.dependsOn]
        : [];
    const outputs = Array.isArray(body.outputs)
      ? body.outputs.filter((o): o is string => typeof o === 'string')
      : typeof body.outputs === 'string'
        ? [body.outputs]
        : [];
    tasks.push({ name, dependsOn: deps, outputs });
  }
  return tasks;
}

const analyzer: Analyzer = {
  id: 'adapter-turbo',
  name: 'Turborepo Adapter',
  description: 'Detects turbo.json and summarizes its pipeline task graph (build/test/lint dependsOn arrays).',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const turboFile = ctx.files.find((f) => f.path === 'turbo.json');
    if (!turboFile) return findings;
    const turbo = await readJson(path.join(ctx.projectRoot, 'turbo.json'));
    const tasks = readTasks(turbo);
    if (tasks.length === 0) {
      findings.push({
        analyzer: 'adapter-turbo',
        file: 'turbo.json',
        message: 'turbo detected but no pipeline/tasks container is readable — check the schema version',
        severity: 'warn',
      });
      return findings;
    }
    const withDeps = tasks.filter((t) => t.dependsOn.length > 0);
    findings.push({
      analyzer: 'adapter-turbo',
      file: 'turbo.json',
      message: `turbo detected: ${tasks.length} pipeline task(s) (${tasks.map((t) => t.name).join(', ')}) — ${withDeps.length} with dependsOn edges (${withDeps.map((t) => `${t.name}←[${t.dependsOn.join(',')}]`).join('; ') || 'none'})`,
      severity: 'info',
    });
    return findings;
  },
};

const emitTurboGraph: CommandSpec = {
  name: 'emit-turbo-graph',
  summary: 'Write .ta/turbo-graph.json — the turbo pipeline task graph with dependsOn edges.',
  description:
    'Reads turbo.json (v1 pipeline or v2 tasks container), extracts every task with its dependsOn and outputs arrays, and writes a graph document with task nodes, edges, and totals. Refuses to overwrite without --force; exits 1 when turbo.json is missing or unreadable.',
  usage: 'ta emit-turbo-graph [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const turboAbs = path.join(root, 'turbo.json');
    let turboExists = false;
    try { await fsp.access(turboAbs); turboExists = true; } catch { /* no turbo.json */ }
    if (!turboExists) {
      ctx.log.error('turbo.json not found — ta emit-turbo-graph needs a turborepo pipeline to read');
      return 1;
    }
    const turbo = await readJson(turboAbs);
    const tasks = readTasks(turbo);
    if (tasks.length === 0) {
      ctx.log.error('turbo.json has no readable pipeline/tasks container (v1 "pipeline" or v2 "tasks")');
      return 1;
    }
    const out = path.join(root, '.ta', 'turbo-graph.json');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.ta/turbo-graph.json already exists — pass --force to overwrite');
      return 2;
    }
    const edges = tasks.flatMap((t) => t.dependsOn.map((d) => ({ from: t.name, to: d })));
    const payload = {
      generatedAt: nowIso(),
      taskCount: tasks.length,
      edgeCount: edges.length,
      tasks,
      edges,
    };
    await atomicWrite(out, JSON.stringify(payload, null, 2) + '\n');
    ctx.log.info(`wrote .ta/turbo-graph.json (${tasks.length} task(s), ${edges.length} dependsOn edge(s))`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-turbo',
  name: 'Turborepo Adapter',
  category: 'adapters',
  description: 'Detects turbo.json, reads pipeline task dependsOn graphs (v1 pipeline / v2 tasks), and emits .ta/turbo-graph.json.',
  keywords: ['turbo', 'turborepo', 'pipeline', 'dependson', 'monorepo'],
  features: [
    { id: 'adapter-turbo:turbo-detect', name: 'Turbo detect', description: 'Detects turbo.json by file presence and reports the task inventory (with a warn when no readable pipeline/tasks container exists).', kind: 'detector' },
    { id: 'adapter-turbo:task-graph', name: 'Task graph', description: 'Builds the graph as task nodes plus derived edges (from → dependsOn target) written into .ta/turbo-graph.json.', kind: 'command' },
    { id: 'adapter-turbo:dependson-read', name: 'DependsOn read', description: 'Extracts each task\'s dependsOn arrays (string or string-list form, ^-prefixed topological deps included) from both schema versions.', kind: 'command' },
    { id: 'adapter-turbo:graph-emit', name: 'Graph emit', description: 'ta emit-turbo-graph writes the full graph with task/edge counts via atomic write; refuses overwrite without --force and exits 1 on a missing/unreadable turbo.json.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
    ctx.registerCommand(emitTurboGraph);
  },
};

export default m;
