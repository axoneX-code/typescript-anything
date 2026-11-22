import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-astro-adapter — Astro island constraints for ported units: island
 * inventory (client: directives + framework component tags), frontmatter
 * fence validation (opening/closing --- at line boundaries), client
 * directive audits (unknown values, missing media/only arguments), and
 * per-page island budgets.
 */

const CLIENT_DIR_RE = /\bclient:(\w+)(?:=([^\s>]+))?/g;
const COMPONENT_TAG_RE = /<([A-Z]\w*)[\s/>]/g;
const VALID_CLIENT = new Set(['load', 'idle', 'visible', 'media', 'only']);
const FENCE_RE = /^---\s*$/gm;
const BUDGET = 5;

interface Directive {
  value: string;
  arg: string | undefined;
}

function collectDirs(text: string): Directive[] {
  const out: Directive[] = [];
  let m: RegExpExecArray | null;
  CLIENT_DIR_RE.lastIndex = 0;
  while ((m = CLIENT_DIR_RE.exec(text)) !== null) out.push({ value: m[1], arg: m[2] });
  return out;
}

function collectTags(text: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  COMPONENT_TAG_RE.lastIndex = 0;
  while ((m = COMPONENT_TAG_RE.exec(text)) !== null) out.push(m[1]);
  return out;
}

const analyzer: Analyzer = {
  id: 'fw-astro-adapter',
  name: 'Astro',
  description: 'Island inventory, frontmatter fence checks, client-directive audits and per-page island budgets for ported Astro projects.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const astroFiles = ctx.files.filter((f) => f.ext === 'astro' && typeof f.text === 'string');
    let totalIslands = 0;
    let totalComponents = 0;
    for (const f of astroFiles) {
      const text = f.text as string;
      const dirs = collectDirs(text);
      const components = collectTags(text);
      totalIslands += dirs.length;
      totalComponents += components.length;
      for (const d of dirs) {
        if (!VALID_CLIENT.has(d.value)) {
          findings.push({
            analyzer: 'fw-astro-adapter', file: f.path, severity: 'error',
            message: `directives: unknown hydration strategy client:${d.value} — valid values are load, idle, visible, media, only`,
          });
        }
        if (d.value === 'media' && d.arg === undefined) {
          findings.push({
            analyzer: 'fw-astro-adapter', file: f.path, severity: 'error',
            message: 'directives: client:media requires a media query argument, e.g. client:media="(max-width: 600px)"',
          });
        }
        if (d.value === 'only' && d.arg === undefined) {
          findings.push({
            analyzer: 'fw-astro-adapter', file: f.path, severity: 'info',
            message: 'directives: bare client:only renders on the server as stub markup — pass a framework hint (client:only="react") to skip SSR entirely',
          });
        }
      }
      const fenceCount = (text.match(FENCE_RE) ?? []).length;
      const firstLine = text.split('\n')[0] ?? '';
      const startsWithFence = /^---\s*$/.test(firstLine);
      if (fenceCount === 1 && startsWithFence) {
        findings.push({
          analyzer: 'fw-astro-adapter', file: f.path, severity: 'error',
          message: 'frontmatter: opening --- fence has no closing --- — everything after the first fence is treated as frontmatter and the component never renders',
        });
      } else if (fenceCount > 1 && !startsWithFence) {
        findings.push({
          analyzer: 'fw-astro-adapter', file: f.path, severity: 'warn',
          message: 'frontmatter: --- fences present but the file does not start with --- — Astro requires frontmatter to open at line 1',
        });
      }
      if (dirs.length > 0) {
        findings.push({
          analyzer: 'fw-astro-adapter', file: f.path, severity: 'info',
          message: `islands: ${dirs.length} client directive(s) (${dirs.map((d) => d.value).join(', ')}), ${components.length} framework component tag(s) (${components.slice(0, 8).join(', ')})`,
        });
      }
      if ((f.path.includes('/pages/') || f.path.startsWith('pages/')) && dirs.length > BUDGET) {
        findings.push({
          analyzer: 'fw-astro-adapter', file: f.path, severity: 'warn',
          message: `budgets: page ships ${dirs.length} hydrated islands (budget ${BUDGET}) — every directive pulls a framework runtime to the client; collapse islands or use client:visible/client:idle`,
        });
      }
    }
    if (astroFiles.length > 0) {
      findings.push({
        analyzer: 'fw-astro-adapter', file: 'src/pages/index.astro', severity: 'info',
        message: `islands: ${totalIslands} client directive(s) across ${totalComponents} framework component(s) in ${astroFiles.length} .astro file(s) — zero-directive components stay server-only`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-astro-adapter',
  name: 'Astro',
  category: 'fw',
  description:
    'Inventories Astro islands and framework components, validates frontmatter fences, audits client: directives, and enforces per-page island budgets.',
  keywords: ['astro', 'islands', 'client-directives', 'frontmatter', 'hydration'],
  features: [
    { id: 'fw-astro-adapter:islands', name: 'Islands', description: 'Counts client: hydration directives and framework component tags per .astro file and project-wide; zero-directive components are noted as server-only.', kind: 'detector' },
    { id: 'fw-astro-adapter:frontmatter', name: 'Frontmatter', description: 'Validates the --- fence pair and that frontmatter opens at line 1, flagging unclosed or misplaced fences.', kind: 'analyzer' },
    { id: 'fw-astro-adapter:directives', name: 'Directives', description: 'Errors on unknown client: strategies, missing client:media query arguments, and notes bare client:only stubs.', kind: 'analyzer' },
    { id: 'fw-astro-adapter:budgets', name: 'Budgets', description: 'Warns when a page under pages/ ships more hydrated islands than the configured budget (default 5) and suggests lazier strategies.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-astro-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
