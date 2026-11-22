import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-vite-adapter — Vite plugin pipeline mapping: parses vite.config.* for
 * the plugins array (factory names, enforce: pre/post ordering), inventories
 * project files that look like custom Vite plugins (name + transform/load
 * hooks), audits dev SSR settings (ssr block, noExternal, import.meta.env.SSR
 * guards), and cross-checks optimizeDeps include/exclude against actual
 * import specifiers.
 */

const PLUGIN_FILE_HINT_RE = /name\s*:\s*['"][\w-]+['"]/;
const PLUGIN_HOOK_RE = /(transform\s*\(|transformIndexHtml\s*\(|\bload\s*\(|configResolved\s*\()/;
const IMPORT_SPEC_RE = /(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g;

function quotedValues(block: string): string[] {
  const out: string[] = [];
  let m: RegExpExecArray | null;
  const re = /['"]([^'"]+)['"]/g;
  while ((m = re.exec(block)) !== null) out.push(m[1]);
  return out;
}

function arrayField(text: string, key: string): string[] {
  const m = new RegExp(`${key}\\s*:\\s*\\[([^\\]]*)\\]`).exec(text);
  return m ? quotedValues(m[1]) : [];
}

const analyzer: Analyzer = {
  id: 'fw-vite-adapter',
  name: 'Vite',
  description: 'Plugin pipeline mapping, custom plugin inventory, dev SSR audits and optimizeDeps cross-checks for ported Vite projects.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const config = ctx.files.find((f) => /^vite\.config\.[cm]?[jt]s$/.test(f.path.split('/').pop() ?? ''));
    const text = typeof config?.text === 'string' ? config.text : '';
    const pluginBlock = /plugins\s*:\s*\[([^\]]*)\]/.exec(text)?.[1] ?? '';
    const pluginNames = pluginBlock.match(/[A-Za-z_]\w*\s*\(/g)?.map((s) => s.replace(/\s*\($/, '')) ?? [];
    const enforceValues = quotedValues((text.match(/enforce\s*:\s*['"][^'"]*['"]/g) ?? []).join(' '));
    const pluginLike = ctx.files.filter(
      (f) =>
        ['ts', 'js', 'mts', 'cts'].includes(f.ext) &&
        typeof f.text === 'string' &&
        PLUGIN_FILE_HINT_RE.test(f.text) &&
        PLUGIN_HOOK_RE.test(f.text),
    );
    const specifiers = new Set<string>();
    for (const f of ctx.files) {
      if (typeof f.text !== 'string' || !['ts', 'tsx', 'js', 'jsx', 'mts', 'cts'].includes(f.ext)) continue;
      let m: RegExpExecArray | null;
      IMPORT_SPEC_RE.lastIndex = 0;
      while ((m = IMPORT_SPEC_RE.exec(f.text)) !== null) specifiers.add(m[1]);
    }
    if (config) {
      findings.push({
        analyzer: 'fw-vite-adapter', file: config.path, severity: 'info',
        message: `plugins: ${pluginNames.length} pipeline entr${pluginNames.length === 1 ? 'y' : 'ies'} (${pluginNames.slice(0, 10).join(', ')}${pluginNames.length > 10 ? ' …' : ''})${enforceValues.length > 0 ? `; enforce ordering: ${enforceValues.join(', ')}` : ' (no enforce ordering declared)'}`,
      });
    } else {
      const viteDep = [...specifiers].some((s) => s === 'vite' || s.startsWith('vite/'));
      if (viteDep) {
        findings.push({
          analyzer: 'fw-vite-adapter', file: 'vite.config.ts', severity: 'warn',
          message: 'plugins: vite is imported but no vite.config.* was found among scanned files — the plugin pipeline (and its ordering) is implicit',
        });
      }
      return findings;
    }
    if (pluginLike.length > 0) {
      findings.push({
        analyzer: 'fw-vite-adapter', file: 'vite.config.ts', severity: 'info',
        message: `transforms: ${pluginLike.length} custom plugin file(s) with name + transform/load hooks (${pluginLike.slice(0, 6).map((f) => f.path).join(', ')}${pluginLike.length > 6 ? ' …' : ''}) — port their hook signatures alongside the pipeline`,
      });
    }
    const ssrBlock = /ssr\s*:\s*\{([^}]*)\}/.exec(text)?.[1];
    const noExternal = ssrBlock ? arrayField(ssrBlock, 'noExternal') : [];
    const ssrGuards = ctx.files.filter(
      (f) => typeof f.text === 'string' && /import\.meta\.env\.SSR/.test(f.text),
    ).length;
    if (ssrBlock || ssrGuards > 0) {
      findings.push({
        analyzer: 'fw-vite-adapter', file: config.path, severity: 'info',
        message: `dev ssr: config ssr block${ssrBlock ? ` keys: ${ssrBlock.split('\n').map((s) => s.trim().split(':')[0]).filter(Boolean).slice(0, 6).join(', ')}` : ' absent'}${noExternal.length > 0 ? `, noExternal: ${noExternal.slice(0, 6).join(', ')}` : ''}; ${ssrGuards} file(s) guard with import.meta.env.SSR`,
      });
    }
    const include = arrayField(text, 'include');
    const exclude = arrayField(text, 'exclude');
    if (text.includes('optimizeDeps') || include.length > 0 || exclude.length > 0) {
      const deadExcludes = exclude.filter(
        (e) => !specifiers.has(e) && ![...specifiers].some((s) => s.startsWith(`${e}/`)),
      );
      const prebundled = include.filter((i) => specifiers.has(i) || [...specifiers].some((s) => s.startsWith(`${i}/`)));
      findings.push({
        analyzer: 'fw-vite-adapter', file: config.path, severity: 'info',
        message: `optimize deps: include [${include.join(', ')}], exclude [${exclude.join(', ')}]; ${prebundled.length}/${include.length} include entr${include.length === 1 ? 'y' : 'ies'} match real imports${deadExcludes.length > 0 ? `; exclude entries never imported: ${deadExcludes.join(', ')} — dead config` : ''}`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-vite-adapter',
  name: 'Vite',
  category: 'fw',
  description:
    'Maps the Vite plugin pipeline (with enforce ordering), inventories custom plugin transform hooks, audits dev SSR settings, and cross-checks optimizeDeps against real imports.',
  keywords: ['vite', 'plugins', 'transforms', 'ssr', 'optimizeDeps'],
  features: [
    { id: 'fw-vite-adapter:plugins', name: 'Plugins', description: 'Extracts the vite.config plugins array (factory names) and enforce: pre/post ordering, warning when vite is imported with no config present.', kind: 'analyzer' },
    { id: 'fw-vite-adapter:transforms', name: 'Transforms', description: 'Inventories project files that implement custom Vite plugins (name + transform/transformIndexHtml/load/configResolved hooks).', kind: 'detector' },
    { id: 'fw-vite-adapter:dev-ssr', name: 'Dev SSR', description: 'Reports the config ssr block (and noExternal entries) plus import.meta.env.SSR guard counts across the project.', kind: 'analyzer' },
    { id: 'fw-vite-adapter:optimize-deps', name: 'Optimize deps', description: 'Cross-checks optimizeDeps include/exclude lists against real import specifiers, flagging dead excludes and unmatched includes.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-vite-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
