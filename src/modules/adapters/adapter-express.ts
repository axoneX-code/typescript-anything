import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, isPlainObject, nowIso, readJson, walkFiles } from '../../util.js';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module, SourceFile } from '../../types.js';

const CODE_EXTS = new Set(['js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'mts', 'cts']);

/** app|router|api|server|route|r receiver with a literal path, optional named handler. */
const ROUTE_RE =
  /(?<![\w$.])(?:app|router|api|server|route|r)\s*\.\s*(get|post|put|delete|patch)\s*\(\s*(['"`])([^'"`\n]+)\2\s*(?:,\s*([A-Za-z_$][\w$]*))?/g;
const ROUTER_RE = /\bexpress\.Router\s*\(|(?<![\w$.])Router\s*\(/g;

interface RouteRow {
  method: string;
  path: string;
  handler: string;
  file: string;
  line: number;
}

function extractRoutes(files: readonly SourceFile[]): RouteRow[] {
  const routes: RouteRow[] = [];
  for (const f of files) {
    if (!CODE_EXTS.has(f.ext) || !f.text) continue;
    ROUTE_RE.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = ROUTE_RE.exec(f.text)) !== null) {
      routes.push({
        method: hit[1],
        path: hit[3],
        handler: hit[4] ?? 'anonymous',
        file: f.path,
        line: f.text.slice(0, hit.index).split('\n').length,
      });
    }
  }
  return routes.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function routerCount(files: readonly SourceFile[]): number {
  let count = 0;
  for (const f of files) {
    if (!CODE_EXTS.has(f.ext) || !f.text) continue;
    ROUTER_RE.lastIndex = 0;
    while (ROUTER_RE.exec(f.text) !== null) count++;
  }
  return count;
}

function expressDep(pkg: Record<string, unknown> | null): string | null {
  const deps: Record<string, unknown> = {};
  if (pkg) {
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
      const v = pkg[key];
      if (isPlainObject(v)) Object.assign(deps, v);
    }
  }
  return 'express' in deps ? (typeof deps.express === 'string' ? deps.express : '*') : null;
}

const analyzer: Analyzer = {
  id: 'adapter-express',
  name: 'Express Adapter',
  description: 'Extracts an express route table (methods, paths, handler names, file:line) from app/router method registrations.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    const dep = expressDep(pkg);
    const routes = extractRoutes(ctx.files);
    const routers = routerCount(ctx.files);
    const filesWithRoutes = new Set(routes.map((r) => r.file)).size;
    if (dep || routes.length > 0) {
      findings.push({
        analyzer: 'adapter-express',
        file: 'package.json',
        message: `express detected${dep ? ` (${dep})` : ''}: ${routes.length} route registration(s) across ${filesWithRoutes} file(s), ${routers} Router instantiation(s)`,
        severity: 'info',
      });
    }
    if (routes.length > 0 && !dep) {
      findings.push({
        analyzer: 'adapter-express',
        file: 'package.json',
        message: `${routes.length} express-style route registration(s) found but express is not declared in package.json — confirm the framework`,
        severity: 'warn',
      });
    }
    const anonymous = routes.filter((r) => r.handler === 'anonymous').length;
    if (anonymous > 0) {
      findings.push({
        analyzer: 'adapter-express',
        file: 'src',
        message: `${anonymous} route(s) use inline handlers — extract named handlers so they become recordable units for ta record`,
        severity: 'info',
      });
    }
    return findings;
  },
};

const emitRoutes: CommandSpec = {
  name: 'emit-routes',
  summary: 'Write .ta/routes.json — the extracted express route table with methods, paths, handlers, and file:line.',
  description:
    'Walks the project, extracts every app|router.<method>("/path", handler) registration with its 1-based line number, and writes .ta/routes.json including per-method counts. Refuses to overwrite an existing table without --force.',
  usage: 'ta emit-routes [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.ta', 'routes.json');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.ta/routes.json already exists — pass --force to overwrite');
      return 2;
    }
    const files = await walkFiles(root);
    const routes = extractRoutes(files);
    const byMethod: Record<string, number> = {};
    for (const r of routes) byMethod[r.method] = (byMethod[r.method] ?? 0) + 1;
    const payload = {
      generatedAt: nowIso(),
      total: routes.length,
      byMethod,
      routers: routerCount(files),
      routes,
    };
    await atomicWrite(out, JSON.stringify(payload, null, 2) + '\n');
    ctx.log.info(`wrote .ta/routes.json (${routes.length} route(s), methods: ${Object.keys(byMethod).join(', ') || 'none'})`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-express',
  name: 'Express Adapter',
  category: 'adapters',
  description: 'Extracts an express route table (method, path, handler, file:line) and emits it as .ta/routes.json.',
  keywords: ['express', 'routes', 'router', 'route-table', 'api'],
  features: [
    { id: 'adapter-express:route-extract', name: 'Route extract', description: 'Scans code files for app|router|api|server|route|r .get/.post/.put/.delete/.patch registrations with a literal path argument and collects them into route rows.', kind: 'analyzer' },
    { id: 'adapter-express:method-map', name: 'Method map', description: 'Aggregates extracted routes into a byMethod count map (get/post/put/delete/patch) reported in findings and written into .ta/routes.json.', kind: 'analyzer' },
    { id: 'adapter-express:handler-names', name: 'Handler names', description: 'Captures the named handler identifier after the path argument, falling back to "anonymous" (surfaced as an extract-named-handlers finding).', kind: 'analyzer' },
    { id: 'adapter-express:lineno-report', name: 'Line report', description: 'Every route row carries a 1-based file:line computed from the match offset, so the table points at the exact registration site. ta emit-routes writes the full table.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
    ctx.registerCommand(emitRoutes);
  },
};

export default m;
