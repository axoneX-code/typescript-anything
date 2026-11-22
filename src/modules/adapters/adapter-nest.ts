import path from 'node:path';
import { isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, Finding, Module, SourceFile } from '../../types.js';

const DECORATOR_RE = /@(Controller|Injectable|Module)\s*\(/g;
const PROVIDERS_RE = /\bproviders\s*:\s*\[([^\]]*)\]/g;
const CLASS_TAIL_RE = /class\s+([A-Za-z_$][\w$]*)/;

interface NestStats {
  counts: Record<string, number>;
  files: number;
  controllers: string[];
  injectables: string[];
  referencedProviders: string[];
  moduleFiles: number;
}

function statsFor(files: readonly SourceFile[]): NestStats {
  const counts: Record<string, number> = { Controller: 0, Injectable: 0, Module: 0 };
  const controllers: string[] = [];
  const injectables: string[] = [];
  const referencedProviders: string[] = [];
  const touched = new Set<string>();
  let moduleFiles = 0;

  for (const f of files) {
    if (!f.isTypescript || !f.text) continue;
    DECORATOR_RE.lastIndex = 0;
    let hit: RegExpExecArray | null;
    while ((hit = DECORATOR_RE.exec(f.text)) !== null) {
      counts[hit[1]]++;
      touched.add(f.path);
      if (hit[1] === 'Module') moduleFiles++;
      if (hit[1] === 'Controller' || hit[1] === 'Injectable') {
        const tail = f.text.slice(hit.index + hit[0].length, hit.index + hit[0].length + 200);
        const cls = CLASS_TAIL_RE.exec(tail);
        if (cls) (hit[1] === 'Controller' ? controllers : injectables).push(cls[1]);
      }
    }
    PROVIDERS_RE.lastIndex = 0;
    while ((hit = PROVIDERS_RE.exec(f.text)) !== null) {
      for (const item of hit[1].split(',')) {
        const trimmed = item.trim();
        if (!trimmed) continue;
        const simple = /^([A-Za-z_$][\w$]*)$/.exec(trimmed);
        if (simple) {
          referencedProviders.push(simple[1]);
          continue;
        }
        const useClass = /(?:useClass|useExisting|useFactory)\s*:\s*([A-Za-z_$][\w$]*)/.exec(trimmed);
        if (useClass) referencedProviders.push(useClass[1]);
      }
    }
  }
  return { counts, files: touched.size, controllers, injectables, referencedProviders, moduleFiles };
}

const analyzer: Analyzer = {
  id: 'adapter-nest',
  name: 'NestJS Adapter',
  description: 'Counts NestJS decorators per type and sketches the DI graph by comparing declared @Injectable classes with @Module providers arrays.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    const hasNestDep =
      pkg !== null &&
      ['dependencies', 'devDependencies', 'peerDependencies'].some((key) => {
        const v = pkg[key];
        return isPlainObject(v) && ('@nestjs/common' in v || '@nestjs/core' in v);
      });
    const s = statsFor(ctx.files);
    const anyDecorator = s.counts.Controller + s.counts.Injectable + s.counts.Module > 0;
    if (hasNestDep || anyDecorator) {
      findings.push({
        analyzer: 'adapter-nest',
        file: 'package.json',
        message: `nest detected${hasNestDep ? ' (@nestjs/common|core dependency)' : ' via decorators'}: ${s.counts.Controller} @Controller, ${s.counts.Injectable} @Injectable, ${s.counts.Module} @Module across ${s.files} file(s)`,
        severity: 'info',
      });
    }
    if (anyDecorator) {
      findings.push({
        analyzer: 'adapter-nest',
        file: 'src',
        message: `decorator counts: ${s.counts.Controller} controller(s), ${s.counts.Injectable} injectable(s), ${s.counts.Module} module(s) — ${s.controllers.length} controller class(es) named, ${s.injectables.length} injectable class(es) named`,
        severity: 'info',
      });
      findings.push({
        analyzer: 'adapter-nest',
        file: 'src',
        message: `provider scan: ${s.referencedProviders.length} provider token(s) referenced across ${s.moduleFiles} @Module declaration(s)`,
        severity: 'info',
      });
      const declared = new Set(s.injectables);
      const referenced = new Set(s.referencedProviders);
      const unreferenced = [...declared].filter((c) => !referenced.has(c));
      findings.push({
        analyzer: 'adapter-nest',
        file: 'src',
        message: `DI sketch: ${declared.size} declared @Injectable class(es), ${[...declared].filter((c) => referenced.has(c)).length} registered in providers;${unreferenced.length ? ` unreferenced: ${unreferenced.slice(0, 8).join(', ')}${unreferenced.length > 8 ? ', …' : ''} — not reachable via any @Module providers array` : ' all injectables are registered'}`,
        severity: unreferenced.length > 0 ? 'warn' : 'info',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'adapter-nest',
  name: 'NestJS Adapter',
  category: 'adapters',
  description: 'Detects NestJS via @Controller/@Injectable/@Module decorators, counts them per type, and sketches the DI graph from providers arrays.',
  keywords: ['nestjs', 'di', 'decorator', 'provider', 'injectable'],
  features: [
    { id: 'adapter-nest:nest-detect', name: 'Nest detect', description: 'Detection combines @nestjs/common|core dependencies with decorator occurrences in TypeScript files (only .ts files are scanned).', kind: 'detector' },
    { id: 'adapter-nest:decorator-count', name: 'Decorator count', description: 'Counts @Controller, @Injectable, and @Module occurrences per file and in total, and resolves the class names that carry them.', kind: 'analyzer' },
    { id: 'adapter-nest:provider-scan', name: 'Provider scan', description: 'Extracts provider tokens from every providers: [...] array — plain identifiers and useClass/useExisting/useFactory objects alike — with per-module totals.', kind: 'analyzer' },
    { id: 'adapter-nest:di-sketch', name: 'DI sketch', description: 'Cross-references declared @Injectable classes against referenced providers; injectables missing from every providers array are reported as a warn finding.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
  },
};

export default m;
