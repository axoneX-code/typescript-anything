import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-fastify-adapter — Fastify plugin and JSON-schema mapping: plugin
 * registration inventory (fastify.register / fastify-plugin wrappers), route
 * schema detection with GET/body mismatches, lifecycle hook inventory with
 * unknown-name checks, and encapsulation notes (decorations made inside
 * non-fp plugins stay scoped).
 */

const FASTIFY_HINT_RE = /(require\(\s*['"]fastify['"]|from\s+['"]fastify['"]|fastify\.register\(|addHook\()/;
const REGISTER_RE = /\.register\(\s*[\w'"]/g;
const FP_IMPORT_RE = /from\s+['"]fastify-plugin['"]|require\(\s*['"]fastify-plugin['"]/;
const HOOK_RE = /\.addHook\(\s*['"](\w+)['"]/g;
const DECORATE_RE = /\.decorate(Request|Reply)?\(\s*['"]/g;
const SCHEMA_ROUTE_RE = /\.(get|post|put|patch|delete|all|head|options)\(\s*(?:['"][^'"]*['"]\s*,\s*)?\{[\s\S]*?schema:\s*\{/g;
const VALID_HOOKS = new Set([
  'onRequest', 'preParsing', 'preValidation', 'preHandler', 'preSerialization',
  'onSend', 'onResponse', 'onError', 'onTimeout', 'onReady', 'onClose', 'onRoute',
]);

const analyzer: Analyzer = {
  id: 'fw-fastify-adapter',
  name: 'Fastify',
  description: 'Plugin registration inventory, route JSON-schema mapping with GET/body checks, lifecycle hook audits and encapsulation notes for ported Fastify servers.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const files = ctx.files.filter(
      (f) => ['ts', 'js', 'tsx', 'jsx'].includes(f.ext) && typeof f.text === 'string' && FASTIFY_HINT_RE.test(f.text),
    );
    let registerCount = 0;
    let fpWrapped = 0;
    let schemaRoutes = 0;
    let decorations = 0;
    const hooks = new Map<string, number>();
    for (const f of files) {
      const text = f.text as string;
      registerCount += (text.match(REGISTER_RE) ?? []).length;
      if (FP_IMPORT_RE.test(text)) fpWrapped++;
      let m: RegExpExecArray | null;
      HOOK_RE.lastIndex = 0;
      while ((m = HOOK_RE.exec(text)) !== null) {
        hooks.set(m[1], (hooks.get(m[1]) ?? 0) + 1);
      }
      DECORATE_RE.lastIndex = 0;
      const fileDecorations = (text.match(new RegExp(DECORATE_RE.source, 'g')) ?? []).length;
      decorations += fileDecorations;
      SCHEMA_ROUTE_RE.lastIndex = 0;
      while ((m = SCHEMA_ROUTE_RE.exec(text)) !== null) {
        schemaRoutes++;
        const method = m[1];
        const window = text.slice(m.index, m.index + 600);
        if (method === 'get' && /body:/.test(window)) {
          findings.push({
            analyzer: 'fw-fastify-adapter', file: f.path, severity: 'warn',
            message: 'json schema: a GET route declares a body schema — Fastify never parses a body for GET; drop the body key or the schema is silently ignored',
          });
        }
      }
      if (fileDecorations > 0 && !FP_IMPORT_RE.test(text)) {
        findings.push({
          analyzer: 'fw-fastify-adapter', file: f.path, severity: 'info',
          message: `encapsulation: ${fileDecorations} decorate() call(s) without fastify-plugin — decorations stay scoped to this plugin's encapsulation context and siblings never see them; wrap the plugin with fp() to share`,
        });
      }
    }
    for (const [name, count] of hooks) {
      if (!VALID_HOOKS.has(name)) {
        findings.push({
          analyzer: 'fw-fastify-adapter', file: 'server.ts', severity: 'error',
          message: `hooks: addHook('${name}') is not a Fastify lifecycle hook (found ${count}x) — the handler never fires; valid names: ${[...VALID_HOOKS].join(', ')}`,
        });
      }
    }
    if (files.length > 0) {
      findings.push({
        analyzer: 'fw-fastify-adapter', file: 'server.ts', severity: 'info',
        message: `plugins: ${registerCount} fastify.register() call(s) across ${files.length} Fastify file(s); ${fpWrapped} file(s) wrapped with fastify-plugin (encapsulation disabled for those)`,
      });
      findings.push({
        analyzer: 'fw-fastify-adapter', file: 'server.ts', severity: 'info',
        message: `json schema: ${schemaRoutes} route option schema(s) detected; hooks: ${hooks.size > 0 ? [...hooks].map(([k, v]) => `${k} (${v})`).join(', ') : 'none declared'}`,
      });
      if (decorations > 0 && fpWrapped === 0) {
        findings.push({
          analyzer: 'fw-fastify-adapter', file: 'server.ts', severity: 'warn',
          message: `encapsulation: ${decorations} decoration(s) exist but no file imports fastify-plugin — cross-plugin requests for those decorators will throw "does not exist"`,
        });
      }
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-fastify-adapter',
  name: 'Fastify',
  category: 'fw',
  description:
    'Maps Fastify plugin registrations, route JSON schemas, lifecycle hooks and encapsulation (fastify-plugin vs scoped decorations) for ported servers.',
  keywords: ['fastify', 'plugins', 'json-schema', 'hooks', 'encapsulation'],
  features: [
    { id: 'fw-fastify-adapter:plugins', name: 'Plugins', description: 'Inventories fastify.register() sites and fastify-plugin (fp) wrappers, flagging which files break encapsulation on purpose.', kind: 'analyzer' },
    { id: 'fw-fastify-adapter:json-schema', name: 'JSON schema', description: 'Detects route option schemas and warns when a GET route declares a body schema that Fastify ignores.', kind: 'analyzer' },
    { id: 'fw-fastify-adapter:hooks', name: 'Hooks', description: 'Collects addHook() lifecycle names per file and errors on names outside the Fastify lifecycle (handlers that would never fire).', kind: 'analyzer' },
    { id: 'fw-fastify-adapter:encapsulation', name: 'Encapsulation', description: 'Flags decorate()/decorateRequest()/decorateReply() calls in non-fp plugin files whose scope stays private to that plugin context.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-fastify-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
