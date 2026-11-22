import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-vue-adapter — Vue SFC constraints for ported units: block inventory and
 * unclosed-block detection (<template>/<script>/<style>), reactivity caveats
 * (props destructuring, props mutation), SSR-unsafe browser APIs inside
 * <script setup>, and plugin-interop leftovers (`this.$` in script setup,
 * app.use() registration inventory).
 */

interface SfcBlock {
  name: string;
  attrs: string;
  startLine: number;
  body: string;
}

function extractBlocks(text: string): SfcBlock[] {
  const blocks: SfcBlock[] = [];
  const re = /<(template|script|style)\b([^>]*)>([\s\S]*?)<\/\1>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const openTag = `<${m[1]}${m[2]}>`;
    const startLine = text.slice(0, m.index + openTag.length).split('\n').length;
    blocks.push({ name: m[1], attrs: m[2], startLine, body: m[3] });
  }
  return blocks;
}

const BROWSER_RE = /\b(window|document|localStorage|sessionStorage)\b/;
const ON_MOUNTED_RE = /\bonMounted\b/;

const analyzer: Analyzer = {
  id: 'fw-vue-adapter',
  name: 'Vue',
  description: 'SFC block parsing, reactivity caveats, SSR guards and plugin-interop checks for ported Vue single-file components.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const sfcFiles = ctx.files.filter((f) => f.ext === 'vue' && typeof f.text === 'string');
    let pluginRegistrations = 0;
    for (const f of ctx.files) {
      if (['ts', 'js'].includes(f.ext) && typeof f.text === 'string' && /\.use\(\s*\w/.test(f.text)) {
        pluginRegistrations += (f.text.match(/\.use\(\s*\w/g) ?? []).length;
      }
    }
    for (const f of sfcFiles) {
      const text = f.text as string;
      const blocks = extractBlocks(text);
      const template = blocks.find((b) => b.name === 'template');
      const script = blocks.find((b) => b.name === 'script');
      const scriptSetup = blocks.find((b) => b.name === 'script' && /setup/.test(b.attrs));
      const styles = blocks.filter((b) => b.name === 'style');
      const unclosed = ['template', 'script', 'style'].filter(
        (n) => new RegExp(`<${n}\\b[^>]*>`).test(text) && !blocks.some((b) => b.name === n),
      );
      if (unclosed.length > 0) {
        findings.push({
          analyzer: 'fw-vue-adapter', file: f.path, severity: 'warn',
          message: `sfc parse: unclosed <${unclosed.join('/')}> block(s) — the SFC compiler will fail on this file`,
        });
      }
      findings.push({
        analyzer: 'fw-vue-adapter', file: f.path, severity: 'info',
        message: `sfc parse: template ${template ? 'yes' : 'no'}, ${scriptSetup ? '<script setup>' : script ? 'classic <script>' : 'no script'}${scriptSetup && script && blocks.filter((b) => b.name === 'script').length > 1 ? ' (both present)' : ''}, styles ${styles.length}${styles.some((s) => /scoped/.test(s.attrs)) ? ' (scoped)' : ''}`,
      });
      if (!template && !script) {
        findings.push({
          analyzer: 'fw-vue-adapter', file: f.path, severity: 'warn',
          message: 'sfc parse: SFC has neither <template> nor <script> — nothing to port',
        });
      }
      const setupBody = scriptSetup?.body ?? script?.body ?? '';
      const scriptStart = scriptSetup?.startLine ?? script?.startLine ?? 1;
      const isSetup = Boolean(scriptSetup);
      if (isSetup && /const\s*\{[^}]*\}\s*=\s*defineProps\(/.test(setupBody)) {
        findings.push({
          analyzer: 'fw-vue-adapter', file: f.path, line: scriptStart, severity: 'warn',
          message: 'reactivity: props are destructured out of defineProps() — values lose reactivity on prop change; keep the props object or use toRefs/computed (Vue 3.5 reactive destructure or the transform is required for this pattern)',
        });
      }
      if (isSetup && /\bprops\.\w+\s*=[^=]/.test(setupBody)) {
        findings.push({
          analyzer: 'fw-vue-adapter', file: f.path, line: scriptStart, severity: 'error',
          message: 'reactivity: mutating props directly — one-way data flow; emit an update event or use a local ref instead',
        });
      }
      if (isSetup) {
        const bodyLines = setupBody.split('\n');
        const offenders: number[] = [];
        for (let i = 0; i < bodyLines.length; i++) {
          if (BROWSER_RE.test(bodyLines[i]) && !ON_MOUNTED_RE.test(bodyLines[i]) && !/typeof\s+\w+/.test(bodyLines[i])) {
            offenders.push(scriptStart + i);
          }
        }
        if (offenders.length > 0) {
          findings.push({
            analyzer: 'fw-vue-adapter', file: f.path, line: offenders[0], severity: 'warn',
            message: `ssr guard: browser API(s) at <script setup> line(s) ${offenders.slice(0, 6).join(', ')} execute during SSR — move into onMounted or guard with typeof window checks`,
          });
        }
        if (/this\.\$/.test(setupBody)) {
          findings.push({
            analyzer: 'fw-vue-adapter', file: f.path, line: scriptStart, severity: 'error',
            message: "plugin interop: `this.$…` inside <script setup> is invalid — there is no component instance `this`; use the composable (useRouter/useStore) instead",
          });
        }
      }
    }
    if (sfcFiles.length > 0 || pluginRegistrations > 0) {
      findings.push({
        analyzer: 'fw-vue-adapter', file: 'src/main.ts', severity: 'info',
        message: `plugin interop: ${pluginRegistrations} app.use() plugin registration(s) across ${ctx.files.length} scanned file(s); ${sfcFiles.length} SFC(s) inventoried`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-vue-adapter',
  name: 'Vue',
  category: 'fw',
  description:
    'Parses Vue SFC blocks, flags reactivity caveats and SSR-unsafe setup code, and maps plugin registrations for ported Vue components.',
  keywords: ['vue', 'sfc', 'reactivity', 'ssr', 'script-setup'],
  features: [
    { id: 'fw-vue-adapter:sfc-parse', name: 'SFC parse', description: 'Inventories <template>/<script>/<style> blocks per SFC, flags classic + setup script pairs and unclosed blocks the compiler would reject.', kind: 'analyzer' },
    { id: 'fw-vue-adapter:reactivity', name: 'Reactivity', description: 'Flags defineProps() destructuring (lost reactivity) and direct props mutation inside <script setup>.', kind: 'analyzer' },
    { id: 'fw-vue-adapter:ssr-guard', name: 'SSR guard', description: 'Flags window/document/localStorage usage at <script setup> scope outside onMounted — that code runs during server render.', kind: 'analyzer' },
    { id: 'fw-vue-adapter:plugin-interop', name: 'Plugin interop', description: 'Errors on `this.$…` in <script setup> (no instance this) and inventories app.use() plugin registrations project-wide.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-vue-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
