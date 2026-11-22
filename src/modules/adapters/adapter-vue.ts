import path from 'node:path';
import { isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

const SCRIPT_TAG_RE = /<script\b[^>]*>/g;
const SCRIPT_TS_RE = /<script\b[^>]*\blang\s*=\s*["']ts["'][^>]*>/g;

interface VueStats {
  dep: string | null;
  sfcCount: number;
  scriptBlocks: number;
  tsBlocks: number;
}

function statsFor(files: readonly { path: string; ext: string; text?: string }[], deps: Record<string, unknown>): VueStats {
  const vueFiles = files.filter((f) => f.ext === 'vue');
  let scriptBlocks = 0;
  let tsBlocks = 0;
  for (const f of vueFiles) {
    const text = f.text ?? '';
    scriptBlocks += (text.match(SCRIPT_TAG_RE) ?? []).length;
    tsBlocks += (text.match(SCRIPT_TS_RE) ?? []).length;
  }
  return {
    dep: 'vue' in deps && typeof deps.vue === 'string' ? deps.vue : 'vue' in deps ? '*' : null,
    sfcCount: vueFiles.length,
    scriptBlocks,
    tsBlocks,
  };
}

const analyzer: Analyzer = {
  id: 'adapter-vue',
  name: 'Vue Adapter',
  description: 'Detects Vue single-file components, counts SFCs, and measures script lang="ts" coverage across the project.',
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
    if (s.dep || s.sfcCount > 0) {
      findings.push({
        analyzer: 'adapter-vue',
        file: 'package.json',
        message: `vue detected${s.dep ? ` (${s.dep})` : ''}: ${s.sfcCount} SFC file(s) with ${s.scriptBlocks} <script> block(s)`,
        severity: 'info',
      });
    }
    if (s.sfcCount > 0 && !s.dep) {
      findings.push({
        analyzer: 'adapter-vue',
        file: 'package.json',
        message: `${s.sfcCount} .vue SFC(s) present but vue is not declared in package.json deps — confirm the framework before porting`,
        severity: 'warn',
      });
    }
    if (s.scriptBlocks > 0) {
      const pct = Math.round((s.tsBlocks / s.scriptBlocks) * 100);
      findings.push({
        analyzer: 'adapter-vue',
        file: 'src',
        message: `script lang="ts" coverage: ${s.tsBlocks}/${s.scriptBlocks} block(s) (${pct}%)${s.tsBlocks < s.scriptBlocks ? ' — non-TS script blocks remain in SFCs' : ' — all SFC script blocks are TypeScript'}`,
        severity: s.tsBlocks < s.scriptBlocks ? 'warn' : 'info',
      });
    } else if (s.sfcCount > 0) {
      findings.push({
        analyzer: 'adapter-vue',
        file: 'src',
        message: `${s.sfcCount} SFC(s) contain no <script> block(s) — template/style only, nothing to port to TS`,
        severity: 'info',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'adapter-vue',
  name: 'Vue Adapter',
  category: 'adapters',
  description: 'Detects Vue single-file components and reports script lang="ts" coverage so the JS→TS port can target non-TS SFCs.',
  keywords: ['vue', 'sfc', 'lang-ts', 'single-file-component'],
  features: [
    { id: 'adapter-vue:vue-detect', name: 'Vue detect', description: 'Detection combines the vue dependency (dep/dev/peer sections) with .vue file presence, warning when SFCs exist without a declared dependency.', kind: 'detector' },
    { id: 'adapter-vue:sfc-count', name: 'SFC count', description: 'Counts .vue single-file components and their <script> blocks across the scanned project, including template-only SFCs (reported separately).', kind: 'analyzer' },
    { id: 'adapter-vue:lang-ts-ratio', name: 'Lang TS ratio', description: 'Measures script lang="ts" coverage as tsBlocks/scriptBlocks with a warn severity while any SFC script block is still plain JS.', kind: 'analyzer' },
    { id: 'adapter-vue:finding-emit', name: 'Finding emit', description: 'Emits structured findings (detect, dep-mismatch warn, coverage ratio, template-only note) consumed by ta analyze and the report pipeline.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
  },
};

export default m;
