import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-svelte-adapter — Svelte constraints for ported units: runes-mode detection
 * (and legacy `$:`/`export let` mixing errors), svelte/store interop counts,
 * compiler-flag checks (svelte.config.js preprocessors vs lang="ts" SFCs),
 * and a11y linting (img alt, onclick without keyboard handler, autofocus).
 */

const RUNES_RE = /\$(state|derived|effect|props|bindable)\b/g;
const LEGACY_LABEL_RE = /^\s*\$:/m;
const LEGACY_PROPS_RE = /\bexport\s+let\s+\w+/;
const SVELTE_OPTIONS_RE = /<svelte:options\s+runes=\{(true|false)\}/;
const STORE_IMPORT_RE = /from\s+['"]svelte\/store['"]/;
const STORE_FACTORY_RE = /\b(writable|readable|derived)\s*\(/g;
const STORE_SUB_RE = /\$([A-Za-z_]\w*)/g;
const RUNE_NAMES = new Set(['state', 'derived', 'effect', 'props', 'bindable']);
const IMG_NO_ALT_RE = /<img\b(?![^>]*\balt=)[^>]*>/g;

function collect(re: RegExp, text: string): string[] {
  re.lastIndex = 0;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(m[1] ?? m[0]);
  return out;
}

const analyzer: Analyzer = {
  id: 'fw-svelte-adapter',
  name: 'Svelte',
  description: 'Runes-mode detection with legacy-mixing errors, store interop, compiler-flag and a11y checks for ported Svelte components.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const svelteFiles = ctx.files.filter((f) => f.ext === 'svelte' && typeof f.text === 'string');
    const config = ctx.files.find((f) => f.path.split('/').pop() === 'svelte.config.js');
    const configText = typeof config?.text === 'string' ? config.text : '';
    const hasPreprocess = /vitePreprocess|preprocess/.test(configText);
    const tsSFCs = svelteFiles.filter((f) => /<script[^>]*lang=["']ts["']/.test(f.text as string));
    let totalSubs = 0;
    let totalStores = 0;
    let runesFiles = 0;
    for (const f of ctx.files) {
      if (typeof f.text !== 'string' || !STORE_IMPORT_RE.test(f.text)) continue;
      totalStores += collect(STORE_FACTORY_RE, f.text).length;
      totalSubs += collect(STORE_SUB_RE, f.text).filter((n) => !RUNE_NAMES.has(n)).length;
    }
    for (const f of svelteFiles) {
      const text = f.text as string;
      const runes = [...new Set(collect(RUNES_RE, text))];
      const hasLegacy = LEGACY_LABEL_RE.test(text) || LEGACY_PROPS_RE.test(text);
      const pinned = SVELTE_OPTIONS_RE.exec(text)?.[1];
      if (runes.length > 0) runesFiles++;
      if (runes.length > 0 && hasLegacy) {
        findings.push({
          analyzer: 'fw-svelte-adapter', file: f.path, severity: 'error',
          message: `runes: file mixes runes (${runes.join(', ')}) with legacy reactivity ($: labels / export let props) — pick one mode per component; <svelte:options runes> cannot combine them`,
        });
      }
      if (pinned) {
        findings.push({
          analyzer: 'fw-svelte-adapter', file: f.path, severity: 'info',
          message: `runes: mode pinned via <svelte:options runes={${pinned}}>; legacy ${pinned === 'true' ? 'props ($:/export let) are errors here' : 'runes are unavailable here'}`,
        });
      }
      const imgsNoAlt = collect(IMG_NO_ALT_RE, text).length;
      if (imgsNoAlt > 0) {
        findings.push({
          analyzer: 'fw-svelte-adapter', file: f.path, severity: 'warn',
          message: `a11y: ${imgsNoAlt} <img> without alt attribute — the Svelte compiler warns on every render`,
        });
      }
      if (/onclick=/.test(text) && !/onkey(down|up|press)=/.test(text)) {
        findings.push({
          analyzer: 'fw-svelte-adapter', file: f.path, severity: 'warn',
          message: 'a11y: onclick handler without a keyboard (onkeydown/onkeyup/onkeypress) equivalent — non-mouse users cannot activate this element',
        });
      }
      if (/autofocus/.test(text)) {
        findings.push({
          analyzer: 'fw-svelte-adapter', file: f.path, severity: 'warn',
          message: 'a11y: autofocus attribute hinders screen-reader and keyboard flow — remove it',
        });
      }
    }
    if (tsSFCs.length > 0 && !hasPreprocess) {
      findings.push({
        analyzer: 'fw-svelte-adapter', file: config ? config.path : 'svelte.config.js', severity: 'warn',
        message: `compiler flags: ${tsSFCs.length} SFC(s) use <script lang="ts"> but svelte.config.js has no vitePreprocess/svelte-preprocess step — TypeScript inside SFCs will not compile`,
      });
    } else if (config) {
      findings.push({
        analyzer: 'fw-svelte-adapter', file: config.path, severity: 'info',
        message: `compiler flags: svelte.config.js found${hasPreprocess ? ' with a preprocess step' : ''}${/compilerOptions/.test(configText) ? ' and compilerOptions' : ''}`,
      });
    }
    if (svelteFiles.length > 0 || totalStores > 0) {
      findings.push({
        analyzer: 'fw-svelte-adapter', file: 'src/App.svelte', severity: 'info',
        message: `stores: ${totalStores} svelte/store factory call(s) (writable/readable/derived) with ${totalSubs} auto-subscription(s) ($store syntax); ${runesFiles} of ${svelteFiles.length} SFC(s) use runes`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-svelte-adapter',
  name: 'Svelte',
  category: 'fw',
  description:
    'Detects Svelte runes mode and legacy-mixing errors, maps store interop, checks compiler flags against lang="ts" SFCs, and lints common a11y traps.',
  keywords: ['svelte', 'runes', 'stores', 'a11y', 'preprocess'],
  features: [
    { id: 'fw-svelte-adapter:runes', name: 'Runes', description: 'Detects $state/$derived/$effect/$props/$bindable usage, pins via <svelte:options runes>, and errors when a file mixes runes with legacy $:/export let reactivity.', kind: 'analyzer' },
    { id: 'fw-svelte-adapter:stores', name: 'Stores', description: 'Counts svelte/store factory calls (writable/readable/derived) and $store auto-subscriptions project-wide, excluding rune identifiers.', kind: 'detector' },
    { id: 'fw-svelte-adapter:compiler-flags', name: 'Compiler flags', description: 'Checks svelte.config.js for a preprocess step whenever SFCs carry <script lang="ts">, and reports compilerOptions presence.', kind: 'analyzer' },
    { id: 'fw-svelte-adapter:a11y', name: 'A11y', description: 'Flags <img> without alt, onclick without a keyboard-event equivalent, and autofocus attributes — the same traps the Svelte compiler warns about.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-svelte-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
