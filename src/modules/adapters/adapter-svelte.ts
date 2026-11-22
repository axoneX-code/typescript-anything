import path from 'node:path';
import { isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/** Svelte 5 runes we look for inside .svelte files. */
const RUNES_RE = /\$(?:state|derived\.by|derived|effect|props)\s*\(/g;

interface SvelteStats {
  dep: string | null;
  depMajor: number;
  fileCount: number;
  runesFiles: number;
  runesHits: number;
}

function statsFor(files: readonly { path: string; ext: string; text?: string }[], deps: Record<string, unknown>): SvelteStats {
  const svelteFiles = files.filter((f) => f.ext === 'svelte');
  let runesFiles = 0;
  let runesHits = 0;
  for (const f of svelteFiles) {
    const text = f.text ?? '';
    RUNES_RE.lastIndex = 0;
    const hits = text.match(RUNES_RE)?.length ?? 0;
    if (hits > 0) {
      runesFiles++;
      runesHits += hits;
    }
  }
  const dep = 'svelte' in deps && typeof deps.svelte === 'string' ? deps.svelte : 'svelte' in deps ? '*' : null;
  const major = dep && dep !== '*' ? Number(/^(\d+)/.exec(dep)?.[1] ?? 0) : 0;
  return { dep, depMajor: major, fileCount: svelteFiles.length, runesFiles, runesHits };
}

const analyzer: Analyzer = {
  id: 'adapter-svelte',
  name: 'Svelte Adapter',
  description: 'Detects .svelte components and the svelte dependency, hinting at Svelte 5 runes usage for typed migration.',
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
    if (s.dep || s.fileCount > 0) {
      findings.push({
        analyzer: 'adapter-svelte',
        file: 'package.json',
        message: `svelte detected${s.dep ? ` (${s.dep})` : ''}: ${s.fileCount} .svelte file(s)`,
        severity: 'info',
      });
    }
    if (s.fileCount > 0 && !s.dep) {
      findings.push({
        analyzer: 'adapter-svelte',
        file: 'package.json',
        message: `${s.fileCount} .svelte file(s) present but svelte is not declared in package.json deps — confirm the framework before porting`,
        severity: 'warn',
      });
    }
    if (s.runesFiles > 0) {
      const versionNote =
        s.depMajor > 0 && s.depMajor < 5
          ? ` — runes require svelte >= 5 but the declared dependency is ${s.dep}`
          : '';
      findings.push({
        analyzer: 'adapter-svelte',
        file: 'src',
        message: `Svelte 5 runes hint: ${s.runesHits} rune call(s) in ${s.runesFiles} file(s) ($state/$derived/$effect/$props)${versionNote} — type reactive state with generics ($state<T>()) and check prop types in the port`,
        severity: s.depMajor > 0 && s.depMajor < 5 ? 'warn' : 'info',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'adapter-svelte',
  name: 'Svelte Adapter',
  category: 'adapters',
  description: 'Detects .svelte components, flags Svelte 5 runes usage, and warns when runes appear against a svelte <5 dependency.',
  keywords: ['svelte', 'runes', 'sfc', 'svelte5'],
  features: [
    { id: 'adapter-svelte:svelte-detect', name: 'Svelte detect', description: 'Detection combines the svelte dependency (dep/dev/peer sections) with .svelte file presence, warning when components exist without a declared dependency.', kind: 'detector' },
    { id: 'adapter-svelte:file-count', name: 'File count', description: 'Counts every .svelte component file in the scanned project and reports the total in the detection finding.', kind: 'analyzer' },
    { id: 'adapter-svelte:runes-hint', name: 'Runes hint', description: 'Scans components for $state/$derived/$derived.by/$effect/$props runes and hints at typed migration; a svelte <5 dependency with runes present is a warn.', kind: 'analyzer' },
    { id: 'adapter-svelte:finding-emit', name: 'Finding emit', description: 'Emits structured findings (detect, dep-mismatch warn, runes hint) consumed by ta analyze and the report pipeline.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
  },
};

export default m;
