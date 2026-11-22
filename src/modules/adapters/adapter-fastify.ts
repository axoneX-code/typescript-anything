import path from 'node:path';
import { isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, Finding, Module, SourceFile } from '../../types.js';

const CODE_EXTS = new Set(['js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'mts', 'cts']);
const FASTIFY_IMPORT_RE = /(?:from\s+['"]fastify['"]|require\(\s*['"]fastify['"]\s*\))/;
const INSTANCE_RE = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:await\s+)?(?:fastify|Fastify)\s*\(/g;
/** fastify-plugin style exports. */
const PLUGIN_RE = /\bfp\s*\(|export\s+default\s+(?:async\s+)?(?:function\b|\()/;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Instances named `const x = fastify(` (plus fastify/app/server defaults). */
function fastifyInstances(files: readonly SourceFile[]): Set<string> {
  const names = new Set<string>(['fastify', 'app', 'server']);
  for (const f of files) {
    if (!CODE_EXTS.has(f.ext) || !f.text) continue;
    INSTANCE_RE.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = INSTANCE_RE.exec(f.text)) !== null) names.add(hit[1]);
  }
  return names;
}

function buildRouteRe(names: Iterable<string>): RegExp {
  const alts = [...names].map(escapeRe).sort((a, b) => b.length - a.length).join('|');
  return new RegExp(
    `(?<![\\w$.])(?:${alts})\\s*\\.\\s*(get|post|put|delete|patch|all|head|opts)\\s*\\(\\s*(['"\`])([^'"\`\\n]+)\\2\\s*(?:,\\s*([A-Za-z_$][\\w$]*))?`,
    'g',
  );
}

interface FastifyStats {
  dep: string | null;
  importers: number;
  instances: string[];
  routes: Array<{ method: string; path: string; handler: string; file: string }>;
  pluginFiles: string[];
}

function statsFor(files: readonly SourceFile[], deps: Record<string, unknown>): FastifyStats {
  const code = files.filter((f) => CODE_EXTS.has(f.ext) && f.text);
  const dep = 'fastify' in deps ? (typeof deps.fastify === 'string' ? deps.fastify : '*') : null;
  const importers = code.filter((f) => FASTIFY_IMPORT_RE.test(f.text as string)).length;
  const instances = fastifyInstances(code);
  const routeRe = buildRouteRe(instances);
  const routes: FastifyStats['routes'] = [];
  for (const f of code) {
    routeRe.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = routeRe.exec(f.text as string)) !== null) {
      routes.push({ method: hit[1], path: hit[3], handler: hit[4] ?? 'anonymous', file: f.path });
    }
  }
  const detected = dep !== null || importers > 0;
  const pluginFiles = detected
    ? code.filter((f) => PLUGIN_RE.test(f.text as string)).map((f) => f.path)
    : [];
  return { dep, importers, instances: [...instances].slice(0, 12), routes, pluginFiles };
}

const analyzer: Analyzer = {
  id: 'adapter-fastify',
  name: 'Fastify Adapter',
  description: 'Detects fastify servers and plugins, extracting instance method registrations as route evidence.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    const deps: Record<string, unknown> = {};
    if (pkg) {
      for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
        const v = pkg[key];
        if (isPlainObject(v)) Object.assign(deps, v);
      }
    }
    const s = statsFor(ctx.files, deps);
    if (s.dep || s.importers > 0) {
      findings.push({
        analyzer: 'adapter-fastify',
        file: 'package.json',
        message: `fastify detected${s.dep ? ` (${s.dep})` : ` via ${s.importers} import site(s)`}: ${s.routes.length} route registration(s) via instances (${s.instances.join(', ') || 'none'})`,
        severity: 'info',
      });
    }
    if (s.importers > 0 && !s.dep) {
      findings.push({
        analyzer: 'adapter-fastify',
        file: 'package.json',
        message: 'fastify imported in source but not declared in package.json deps — add it or drop the imports',
        severity: 'warn',
      });
    }
    if ((s.dep || s.importers > 0) && s.routes.length > 0) {
      const first = s.routes[0];
      findings.push({
        analyzer: 'adapter-fastify',
        file: first.file,
        message: `route extraction: ${s.routes.length} registration(s) (e.g. ${first.method} ${first.path} → ${first.handler}) — wrap handlers as named functions for ta record`,
        severity: 'info',
      });
    }
    if (s.pluginFiles.length > 0) {
      findings.push({
        analyzer: 'adapter-fastify',
        file: s.pluginFiles[0],
        message: `plugin exports flagged in ${s.pluginFiles.length} file(s) (${s.pluginFiles.slice(0, 8).join(', ')}${s.pluginFiles.length > 8 ? ', …' : ''}) — plugins are the natural record/replay boundary`,
        severity: 'info',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'adapter-fastify',
  name: 'Fastify Adapter',
  category: 'adapters',
  description: 'Detects fastify servers (dependency, imports, named instances), extracts instance route registrations, and flags plugin-style exports.',
  keywords: ['fastify', 'routes', 'plugin', 'fp', 'server'],
  features: [
    { id: 'adapter-fastify:fastify-detect', name: 'Fastify detect', description: 'Detection combines the fastify dependency with import/require sites, warning when imports exist without a declared dependency.', kind: 'detector' },
    { id: 'adapter-fastify:route-extract', name: 'Route extract', description: 'Builds a dynamic receiver regex from detected instance names (const x = fastify()/Fastify() plus fastify/app/server defaults) and extracts .get/.post/.put/.delete/.patch/.all/.head/.opts registrations with literal paths.', kind: 'analyzer' },
    { id: 'adapter-fastify:plugin-flag', name: 'Plugin flag', description: 'Flags files that mix a fastify reference with fp(...) or default-export-function shapes as plugin modules — the suggested record/replay boundary.', kind: 'analyzer' },
    { id: 'adapter-fastify:finding-emit', name: 'Finding emit', description: 'Emits structured findings (detect, dep-mismatch warn, route summary, plugin list) consumed by ta analyze and the report pipeline.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
  },
};

export default m;
