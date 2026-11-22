import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-express-adapter — Express middleware chain mapping: middleware and
 * error-middleware (4-arity) registration inventory, route table per HTTP
 * method with duplicate detection, error-handler coverage, and sub-router
 * mounting (app.use('/prefix', router) + express.Router()).
 */

const EXPRESS_HINT_RE = /(require\(\s*['"]express['"]|from\s+['"]express['"]|app\.use\(|express\.Router\()/;
const ROUTE_RE = /(?:app|router)\.(get|post|put|patch|delete|all|head|options)\(\s*['"]([^'"]+)['"]/g;
const MOUNT_RE = /(?:app|router)\.use\(\s*['"]([^'"]+)['"]\s*,\s*(\w+)/g;
const ERR_MIDDLEWARE_RE = /\(\s*(err|error)\s*,\s*\w+\s*,\s*\w+\s*,\s*(next)\s*\)/;

const analyzer: Analyzer = {
  id: 'fw-express-adapter',
  name: 'Express',
  description: 'Middleware chain mapping, route tables with duplicate detection, error-handler coverage and sub-router mounting for ported Express apps.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const files = ctx.files.filter(
      (f) => ['ts', 'js', 'tsx', 'jsx'].includes(f.ext) && typeof f.text === 'string' && EXPRESS_HINT_RE.test(f.text),
    );
    const routeMap = new Map<string, string[]>();
    const mounts: { prefix: string; router: string; file: string }[] = [];
    let middlewareCount = 0;
    let errorHandlers = 0;
    let routerCount = 0;
    for (const f of files) {
      const text = f.text as string;
      const lines = text.split('\n');
      let firstRouteLine = -1;
      let firstErrorLine = -1;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (firstRouteLine < 0 && /(?:app|router)\.(get|post|put|patch|delete|all|head|options)\(\s*['"]/.test(line)) {
          firstRouteLine = i + 1;
        }
        if (/\.use\(/.test(line)) {
          middlewareCount++;
          if (ERR_MIDDLEWARE_RE.test(line) || ERR_MIDDLEWARE_RE.test(lines[i + 1] ?? '')) {
            errorHandlers++;
            if (firstErrorLine < 0) firstErrorLine = i + 1;
          }
        }
      }
      if (firstErrorLine >= 0 && firstRouteLine >= 0 && firstErrorLine < firstRouteLine) {
        findings.push({
          analyzer: 'fw-express-adapter', file: f.path, line: firstErrorLine, severity: 'warn',
          message: `middleware: error-handling middleware at line ${firstErrorLine} is registered before the first route (line ${firstRouteLine}) — Express only reaches it for routes registered earlier; move it last`,
        });
      }
      ROUTE_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = ROUTE_RE.exec(text)) !== null) {
        const key = `${m[1].toUpperCase()} ${m[2]}`;
        if (!routeMap.has(key)) routeMap.set(key, []);
        routeMap.get(key)?.push(f.path);
      }
      MOUNT_RE.lastIndex = 0;
      while ((m = MOUNT_RE.exec(text)) !== null) mounts.push({ prefix: m[1], router: m[2], file: f.path });
      routerCount += (text.match(/express\.Router\(\)/g) ?? []).length;
    }
    const duplicates = [...routeMap.entries()].filter(([, fl]) => fl.length > 1);
    if (files.length > 0) {
      findings.push({
        analyzer: 'fw-express-adapter', file: 'app.ts', severity: 'info',
        message: `middleware: ${middlewareCount} app/router.use() registration(s) across ${files.length} Express file(s); error handlers ${errorHandlers}; routers ${routerCount}`,
      });
      findings.push({
        analyzer: 'fw-express-adapter', file: 'app.ts', severity: 'info',
        message: `routes: ${routeMap.size} distinct method+path route(s)${mounts.length > 0 ? `, mounts: ${mounts.map((x) => `${x.router}@${x.prefix} (${x.file})`).slice(0, 6).join(', ')}` : ''}`,
      });
    }
    if (files.length > 0 && errorHandlers === 0) {
      findings.push({
        analyzer: 'fw-express-adapter', file: 'app.ts', severity: 'warn',
        message: 'error handlers: no 4-arity (err, req, res, next) middleware found — sync throws and failed async calls crash the ported server; add one as the final middleware',
      });
    }
    for (const [key, fl] of duplicates.slice(0, 6)) {
      findings.push({
        analyzer: 'fw-express-adapter', file: fl[0], severity: 'warn',
        message: `routes: duplicate route ${key} registered in ${fl.length} file(s) (${fl.slice(0, 4).join(', ')}) — only the first registration wins`,
      });
    }
    for (const mount of mounts) {
      const routerDefined = files.some((f) => {
        const text = f.text as string;
        return new RegExp(`(const|let|var)\\s+${mount.router}\\s*=\\s*express\\.Router\\(`).test(text);
      });
      if (!routerDefined) {
        findings.push({
          analyzer: 'fw-express-adapter', file: mount.file, severity: 'warn',
          message: `mounting: app.use('${mount.prefix}', ${mount.router}) but no express.Router() named ${mount.router} found — the mount is a no-op`,
        });
      }
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-express-adapter',
  name: 'Express',
  category: 'fw',
  description:
    'Maps Express middleware chains, route tables with duplicate detection, error-handler coverage, and sub-router mounts for ported servers.',
  keywords: ['express', 'middleware', 'routes', 'router', 'error-handling'],
  features: [
    { id: 'fw-express-adapter:middleware', name: 'Middleware', description: 'Inventories app/router.use() registrations and flags error middleware registered before the routes it should catch.', kind: 'analyzer' },
    { id: 'fw-express-adapter:routes', name: 'Routes', description: 'Builds the method+path route table per file and warns on routes registered more than once across the project.', kind: 'analyzer' },
    { id: 'fw-express-adapter:error-handlers', name: 'Error handlers', description: 'Detects 4-arity (err, req, res, next) handlers and warns when the project has none (unhandled async throws crash the process).', kind: 'analyzer' },
    { id: 'fw-express-adapter:mounting', name: 'Mounting', description: 'Extracts app.use(prefix, router) mounts, verifies each router is created via express.Router(), and reports the mount table.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-express-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
