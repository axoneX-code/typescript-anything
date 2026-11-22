import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-next-adapter — Next.js app-router constraints: route map (page/layout/
 * route/error entries), edge vs nodejs runtime split with node: builtin
 * checks, next.config guards (output mode, experimental keys, next major),
 * and app-router segment casing / dynamic-param conflict checks.
 */

const APP_FILE_RE = /^(page|layout|template|loading|error|not-found|global-error|route|default)\.(t|j)sx?$/;
const NODE_IMPORT_RE = /(?:from\s+['"]|require\(\s*['"])node:(\w+)['"]/g;
const RUNTIME_RE = /export\s+const\s+runtime\s*=\s*['"](edge|nodejs)['"]/;
const USE_CLIENT_RE = /^['"]use client['"]/m;

interface AppEntry {
  file: string;
  segs: string[];
  kind: string;
}

function appEntries(paths: readonly string[]): AppEntry[] {
  const out: AppEntry[] = [];
  for (const p of paths) {
    const segs = p.split('/');
    const ai = segs.lastIndexOf('app');
    if (ai !== 0 && !(ai === 1 && segs[0] === 'src')) continue;
    const kind = APP_FILE_RE.exec(segs[segs.length - 1])?.[1];
    if (kind) out.push({ file: p, segs: segs.slice(ai + 1, -1), kind });
  }
  return out;
}

function routePath(segs: readonly string[]): string {
  const clean = segs
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => {
      if (/^\[\[?\.\.\.[^\]]*\]\]?$/.test(s)) return '*';
      const dyn = /^\[([^\].]+)\]$/.exec(s)?.[1];
      return dyn ? `:${dyn}` : s;
    });
  return '/' + clean.join('/');
}

function nodeImports(text: string): string[] {
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  NODE_IMPORT_RE.lastIndex = 0;
  while ((m = NODE_IMPORT_RE.exec(text)) !== null) found.add(m[1]);
  return [...found];
}

async function nextRange(root: string): Promise<string | null> {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    const deps = pkg.dependencies;
    if (typeof deps === 'object' && deps !== null && typeof (deps as Record<string, unknown>).next === 'string') {
      return (deps as Record<string, string>).next;
    }
    return null;
  } catch {
    return null;
  }
}

const analyzer: Analyzer = {
  id: 'fw-next-adapter',
  name: 'Next.js',
  description: 'App-router route map, edge/nodejs runtime split, next.config guards and segment casing checks for ported Next.js projects.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const range = await nextRange(ctx.projectRoot);
    const major = range ? Number(/^[\D]*(\d+)/.exec(range)?.[1] ?? 0) : 0;
    const entries = appEntries(ctx.files.map((f) => f.path));
    const pages = entries.filter((e) => e.kind === 'page');
    if (entries.length > 0 || range) {
      const list = pages.slice(0, 10).map((p) => routePath(p.segs)).join(', ');
      findings.push({
        analyzer: 'fw-next-adapter', file: 'package.json', severity: 'info',
        message: `app-router map: ${pages.length} page(s) (${list}${pages.length > 10 ? ' …' : ''}), ${entries.filter((e) => e.kind === 'layout').length} layout(s), ${entries.filter((e) => e.kind === 'route').length} route handler(s)${range ? `, next ${range}` : ''}`,
      });
    }
    if (entries.length > 0 && major > 0 && major < 13) {
      findings.push({
        analyzer: 'fw-next-adapter', file: 'package.json', severity: 'warn',
        message: `next ${range} is below the app-router minimum (13) while app/ entries exist — bump next before porting route handlers`,
      });
    }
    for (const e of entries.filter((x) => x.kind === 'error' || x.kind === 'global-error')) {
      const text = ctx.files.find((f) => f.path === e.file)?.text ?? '';
      if (text && !USE_CLIENT_RE.test(text)) {
        findings.push({
          analyzer: 'fw-next-adapter', file: e.file, severity: 'warn',
          message: `${e.kind}.tsx must be a client component — add the 'use client' directive at the top (error boundaries render client-side)`,
        });
      }
    }
    for (const f of ctx.files) {
      const base = f.path.split('/').pop() ?? '';
      const isRouteOrMiddleware = /^route\.(t|j)sx?$/.test(base) || /^middleware\.(ts|js)$/.test(base);
      if (!isRouteOrMiddleware || !f.text) continue;
      const builtins = nodeImports(f.text);
      if (builtins.length === 0) continue;
      const runtime = RUNTIME_RE.exec(f.text)?.[1];
      if (runtime === 'edge' || (base.startsWith('middleware.') && runtime !== 'nodejs')) {
        findings.push({
          analyzer: 'fw-next-adapter', file: f.path, severity: 'error',
          message: `runtime split: node builtin(s) ${builtins.join(', ')} imported in ${base.startsWith('middleware.') ? 'middleware (always edge)' : `an edge-runtime entry (${runtime})`} — edge has no node: APIs; move to a nodejs route or a web-standard API`,
        });
      } else if (!runtime) {
        findings.push({
          analyzer: 'fw-next-adapter', file: f.path, severity: 'info',
          message: `runtime split: node builtin(s) ${builtins.join(', ')} used without export const runtime = 'nodejs' — declare it so the route never deploys to edge`,
        });
      }
    }
    const config = ctx.files.find((f) => /^next\.config\.[cm]?[jt]s$/.test(f.path.split('/').pop() ?? ''));
    if (config?.text) {
      const output = /output:\s*['"](export|standalone|server)['"]/.exec(config.text)?.[1];
      const experimental = /experimental:\s*\{([^}]*)\}/.exec(config.text)?.[1];
      const keys = experimental
        ? experimental.split('\n').map((s) => s.trim().split(':')[0]).filter(Boolean).slice(0, 8).join(', ')
        : '';
      findings.push({
        analyzer: 'fw-next-adapter', file: config.path, severity: 'info',
        message: `config guard: next.config found${output ? `, output: ${output}` : ''}${keys ? `, experimental keys: ${keys}` : ''}`,
      });
    } else if (entries.length > 0) {
      findings.push({
        analyzer: 'fw-next-adapter', file: 'next.config.js', severity: 'info',
        message: 'config guard: no next.config.* found — app-router projects benefit from an explicit config even when defaults are used',
      });
    }
    const dynByParent = new Map<string, Set<string>>();
    for (const e of entries) {
      for (const seg of e.segs) {
        if (/[A-Z]/.test(seg)) {
          findings.push({
            analyzer: 'fw-next-adapter', file: e.file, severity: 'error',
            message: `casing: app-router segment '${seg}' contains uppercase letters — segments must be lowercase kebab or [dynamic]; casing breaks route matching on case-sensitive filesystems`,
          });
        }
        const dyn = /\[([^\].]+)\]/.exec(seg)?.[1];
        if (dyn) {
          const key = e.segs.join('/');
          if (!dynByParent.has(key)) dynByParent.set(key, new Set());
          dynByParent.get(key)?.add(dyn);
        }
      }
    }
    for (const [parent, names] of dynByParent) {
      if (names.size > 1) {
        findings.push({
          analyzer: 'fw-next-adapter', file: `app/${parent}`, severity: 'error',
          message: `casing: conflicting dynamic segment names ${[...names].join(' vs ')} at the same route level — sibling dynamic segments must share one param name`,
        });
      }
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-next-adapter',
  name: 'Next.js',
  category: 'fw',
  description:
    'Maps app-router routes, splits edge/nodejs runtimes with node: import checks, audits next.config guards, and enforces segment casing for ported Next.js apps.',
  keywords: ['next', 'nextjs', 'app-router', 'edge', 'ssr'],
  features: [
    { id: 'fw-next-adapter:router-map', name: 'Router map', description: 'Enumerates app/ page, layout, route-handler and error entries into a route map summary and enforces the client-component directive on error boundaries.', kind: 'analyzer' },
    { id: 'fw-next-adapter:runtime-split', name: 'Runtime split', description: "Reads export const runtime declarations and flags node: builtin imports inside edge runtime routes, middleware, and undeclared node-dependent routes.", kind: 'analyzer' },
    { id: 'fw-next-adapter:config-guards', name: 'Config guards', description: 'Audits next.config.* for output mode and experimental keys, warns on missing config, and checks the declared next major supports the app router.', kind: 'analyzer' },
    { id: 'fw-next-adapter:casing', name: 'Casing', description: 'Errors on uppercase app-router segments and on conflicting dynamic param names at the same route level.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-next-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
