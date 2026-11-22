import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-edge-adapter — constraint linter for edge runtimes. Edge-eligible files
 * (middleware/_worker/_edge entries and /edge/ trees) are checked for node:
 * builtin imports (unavailable), Node-style req/res/Buffer/process APIs,
 * script size caps, and top-level awaits that inflate cold start.
 */

const EDGE_FILE_RE = /(^|\/)(middleware|_worker|_edge)\.(t|j)sx?$|\/edge\//;
const NODE_IMPORT_RE = /(?:from\s+['"]|require\(\s*['"])(node:\w+|\bfs\b|\bpath\b|\bchild_process\b)['"]/g;
const NODE_API_RE = /\b(req\.socket|res\.writeHead\(|res\.write\(|Buffer\.|process\.(stdout|stderr|cwd))\b/g;
const WEB_API_RE = /\b(new Response\(|new Request\(|fetch\(|Response\.redirect\(|crypto\.randomUUID\()/g;
const SIZE_CAP = 1_000_000;
const SIZE_WARN = 250_000;

function topLevelAwaitLines(text: string): number[] {
  const out: number[] = [];
  let depth = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (depth === 0 && /\bawait\b/.test(line) && !/=>\s*(async\b)?\{?/.test(line) && !/async\s+function/.test(line)) {
      out.push(i + 1);
    }
    depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
    if (depth < 0) depth = 0;
  }
  return out;
}

function collect(re: RegExp, text: string): string[] {
  re.lastIndex = 0;
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.add(m[1] ?? m[0]);
  return [...out];
}

const analyzer: Analyzer = {
  id: 'fw-edge-adapter',
  name: 'Edge',
  description: 'Constraint linter for edge runtimes: node: imports, Node-style APIs, script size caps and cold-start awaits.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const edgeFiles = ctx.files.filter((f) => EDGE_FILE_RE.test(f.path) && ['ts', 'tsx', 'js', 'jsx'].includes(f.ext));
    let webApiUses = 0;
    for (const f of edgeFiles) {
      const text = typeof f.text === 'string' ? f.text : '';
      if (!text) continue;
      const builtins = collect(NODE_IMPORT_RE, text);
      if (builtins.length > 0) {
        findings.push({
          analyzer: 'fw-edge-adapter', file: f.path, severity: 'error',
          message: `constraints: node module(s) ${builtins.join(', ')} imported in edge code — edge runtimes ship no node: APIs; swap for web standards (Response, URL, Web Crypto) or move the logic to a serverful runtime`,
        });
      }
      const nodeApis = collect(NODE_API_RE, text);
      if (nodeApis.length > 0) {
        findings.push({
          analyzer: 'fw-edge-adapter', file: f.path, severity: 'warn',
          message: `request mock: Node-style API(s) ${nodeApis.join(', ')} — edge request/response objects are web-standard (Request/Response with .headers.get, .arrayBuffer) and reject Express-style req/res`,
        });
      }
      webApiUses += (text.match(WEB_API_RE) ?? []).length;
      const tla = topLevelAwaitLines(text);
      if (tla.length > 0) {
        findings.push({
          analyzer: 'fw-edge-adapter', file: f.path, line: tla[0], severity: 'warn',
          message: `cold start: top-level await at line(s) ${tla.slice(0, 5).join(', ')} — every edge cold start blocks on it; prefetch in a build step or lazy-load inside the handler`,
        });
      }
      if (f.bytes > SIZE_CAP) {
        findings.push({
          analyzer: 'fw-edge-adapter', file: f.path, severity: 'error',
          message: `size cap: edge entry is ${(f.bytes / 1000).toFixed(0)}KB — deployments reject multi-MB scripts; dynamic-import the heavy half`,
        });
      } else if (f.bytes > SIZE_WARN) {
        findings.push({
          analyzer: 'fw-edge-adapter', file: f.path, severity: 'info',
          message: `size cap: edge entry is ${(f.bytes / 1000).toFixed(0)}KB (${SIZE_WARN / 1000}KB budget) — trim dependencies before it blocks deployment`,
        });
      }
    }
    if (edgeFiles.length > 0) {
      findings.push({
        analyzer: 'fw-edge-adapter', file: 'middleware.ts', severity: 'info',
        message: `constraints: ${edgeFiles.length} edge-eligible file(s) scanned; ${webApiUses} web-standard API call(s) (Response/Request/fetch/randomUUID) confirmed — port request mocks to the web shape`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-edge-adapter',
  name: 'Edge',
  category: 'fw',
  description:
    'Lints edge-runtime constraints: forbidden node: imports, Node-style request/response APIs, script size caps, and cold-start blocking top-level awaits.',
  keywords: ['edge', 'middleware', 'workers', 'web-standard', 'cold-start'],
  features: [
    { id: 'fw-edge-adapter:constraints', name: 'Constraints', description: 'Flags node: (and bare fs/path/child_process) imports plus Node API usage in middleware/_worker/_edge entries as edge-incompatible.', kind: 'analyzer' },
    { id: 'fw-edge-adapter:request-mock', name: 'Request mock', description: 'Detects Express-style req.socket/res.writeHead/Buffer usage and confirms web-standard Response/Request/fetch shapes for replay mocks.', kind: 'analyzer' },
    { id: 'fw-edge-adapter:size-cap', name: 'Size cap', description: 'Warns past 250KB and errors past 1MB per edge entry, mirroring deployment script limits.', kind: 'policy' },
    { id: 'fw-edge-adapter:cold-start', name: 'Cold start', description: 'Finds top-level awaits in edge entries that block every cold start, with lazy-load advice.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-edge-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
