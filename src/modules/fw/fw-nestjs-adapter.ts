import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-nestjs-adapter — NestJS DI and decorator mapping: constructor-injected
 * providers cross-checked against @Module providers/controllers, decorator
 * inventory (@Injectable/@Controller/@Module/@Inject/@UseGuards/@Catch),
 * module import graph with cycle detection, and guard usage (APP_GUARD global
 * registrations, CanActivate implementations).
 */

const NEST_HINT_RE = /@(Injectable|Controller|Module)\s*\(|from\s+['"]@nestjs\//;
const CTOR_RE = /constructor\s*\(([^)]*)\)/;
const INJECT_PARAM_RE = /(?:private|public|protected|readonly|\s)*(\w+)\s*:\s*([A-Za-z_][\w.]*)/g;
const ARRAY_FIELD_RE = /(providers|controllers|imports)\s*:\s*\[([^\]]*)\]/g;
const CLASS_RE = /export\s+class\s+(\w+)/;
const DECORATOR_RE = /@(Injectable|Controller|Module|Inject|Optional|UseGuards|Catch|Dependency)\b/g;

function splitIdents(body: string): string[] {
  return body.split(/[,\s]+/).filter((s) => /^[A-Za-z_]\w*$/.test(s));
}

function findCycle(edges: Map<string, string[]>): string[] | null {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    state.set(node, 1);
    stack.push(node);
    for (const next of edges.get(node) ?? []) {
      if (state.get(next) === 1) return [...stack.slice(stack.indexOf(next)), next];
      if (!state.has(next)) {
        const found = visit(next);
        if (found) return found;
      }
    }
    state.set(node, 2);
    stack.pop();
    return null;
  };
  for (const node of edges.keys()) {
    if (!state.has(node)) {
      const cycle = visit(node);
      if (cycle) return cycle;
    }
  }
  return null;
}

const analyzer: Analyzer = {
  id: 'fw-nestjs-adapter',
  name: 'NestJS',
  description: 'DI cross-checks, decorator inventory, module graph cycles and guard audits for ported NestJS code.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const files = ctx.files.filter(
      (f) => ['ts', 'tsx'].includes(f.ext) && typeof f.text === 'string' && NEST_HINT_RE.test(f.text),
    );
    const provided = new Set<string>();
    const edges = new Map<string, string[]>();
    const classByFile = new Map<string, string>();
    const decoratorCounts = new Map<string, number>();
    let injectedTotal = 0;
    let appGuards = 0;
    let canActivate = 0;
    for (const f of files) {
      const text = f.text as string;
      ARRAY_FIELD_RE.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = ARRAY_FIELD_RE.exec(text)) !== null) {
        for (const id of splitIdents(am[2])) {
          if (am[1] === 'imports') continue;
          provided.add(id);
        }
      }
      const cls = CLASS_RE.exec(text)?.[1];
      if (cls) classByFile.set(f.path, cls);
      for (const d of text.match(DECORATOR_RE) ?? []) {
        const name = d.slice(1);
        decoratorCounts.set(name, (decoratorCounts.get(name) ?? 0) + 1);
      }
      if (/APP_GUARD/.test(text)) appGuards++;
      if (/canActivate\s*\(/.test(text)) canActivate++;
    }
    for (const f of files) {
      const text = f.text as string;
      const ctor = CTOR_RE.exec(text);
      if (!ctor) continue;
      const injected: string[] = [];
      INJECT_PARAM_RE.lastIndex = 0;
      let pm: RegExpExecArray | null;
      while ((pm = INJECT_PARAM_RE.exec(ctor[1])) !== null) {
        const typeToken = pm[2].split('.').pop() ?? '';
        if (typeToken && /^[A-Z]/.test(typeToken)) injected.push(typeToken);
      }
      if (injected.length === 0) continue;
      injectedTotal += injected.length;
      const missing = injected.filter((t) => !provided.has(t));
      if (missing.length > 0) {
        findings.push({
          analyzer: 'fw-nestjs-adapter', file: f.path, severity: 'warn',
          message: `di: constructor injects ${missing.join(', ')} but no @Module providers/controllers array in the project lists ${missing.length > 1 ? 'them' : 'it'} — Nest throws "Nest can't resolve dependencies" at bootstrap`,
        });
      }
    }
    for (const f of files) {
      const text = f.text as string;
      const cls = classByFile.get(f.path);
      if (!cls) continue;
      ARRAY_FIELD_RE.lastIndex = 0;
      let am: RegExpExecArray | null;
      while ((am = ARRAY_FIELD_RE.exec(text)) !== null) {
        if (am[1] !== 'imports') continue;
        const ids = splitIdents(am[2]);
        if (ids.length > 0) edges.set(cls, ids);
      }
    }
    const cycle = findCycle(edges);
    if (cycle) {
      findings.push({
        analyzer: 'fw-nestjs-adapter', file: 'app.module.ts', severity: 'error',
        message: `modules: import cycle ${cycle.join(' -> ')} — Nest instantiates modules in graph order and this ring breaks forward refs; break it with a shared module`,
      });
    }
    if (files.length > 0) {
      findings.push({
        analyzer: 'fw-nestjs-adapter', file: 'app.module.ts', severity: 'info',
        message: `decorators: ${[...decoratorCounts].map(([k, v]) => `${k} (${v})`).join(', ') || 'none'} across ${files.length} NestJS file(s); ${injectedTotal} constructor injection(s) checked against ${provided.size} provided token(s)`,
      });
      findings.push({
        analyzer: 'fw-nestjs-adapter', file: 'app.module.ts', severity: 'info',
        message: `guards: ${decoratorCounts.get('UseGuards') ?? 0} @UseGuards usage(s), ${canActivate} canActivate() implementation(s), ${appGuards} APP_GUARD registration(s)${appGuards > 0 ? ' (global guard order matters — first registration wins)' : ''}`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-nestjs-adapter',
  name: 'NestJS',
  category: 'fw',
  description:
    'Cross-checks NestJS constructor DI against module providers, inventories decorators, detects module import cycles, and audits guards for ported apps.',
  keywords: ['nestjs', 'di', 'decorators', 'modules', 'guards'],
  features: [
    { id: 'fw-nestjs-adapter:di', name: 'DI', description: 'Extracts constructor-injected tokens and warns when no providers/controllers array in the project provides them (bootstrap would fail).', kind: 'analyzer' },
    { id: 'fw-nestjs-adapter:decorators', name: 'Decorators', description: 'Counts @Injectable/@Controller/@Module/@Inject/@Optional/@UseGuards/@Catch usage per project and reports the total injection surface.', kind: 'detector' },
    { id: 'fw-nestjs-adapter:modules', name: 'Modules', description: 'Builds the @Module imports graph between exported classes and errors on cycles with the exact ring path.', kind: 'analyzer' },
    { id: 'fw-nestjs-adapter:guards', name: 'Guards', description: 'Inventories @UseGuards usage, canActivate() implementations, and APP_GUARD global registrations (order-sensitive).', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-nestjs-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
