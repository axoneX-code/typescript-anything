import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';
import { walkFiles } from '../../util.js';

/** Known-heavy builtins worth flagging per file. */
const HEAVY_MODULES: Array<{ label: string; forms: string[] }> = [
  { label: 'node:crypto', forms: ['node:crypto', 'crypto'] },
  { label: 'node:fs/promises', forms: ['node:fs/promises', 'fs/promises'] },
];

function importSpecs(text: string): string[] {
  const specs: string[] = [];
  const clean = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
  const res: RegExp[] = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of res) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(clean)) !== null) specs.push(m[1]!);
  }
  return specs;
}

function isRelative(spec: string): boolean {
  return spec.startsWith('./') || spec.startsWith('../');
}

const bundleHints: ReporterSection = {
  id: 'metrics-bundle-hints',
  title: 'Bundle hints',
  order: 510,
  description: 'Per-file counts of heavy builtin imports (node:crypto, node:fs/promises) and a top-10 relative fan-in table of the most-imported local files.',
  render: async (rctx): Promise<string> => {
    const root = rctx.config.entry;
    const files = (await walkFiles(root)).filter((f) =>
      ['ts', 'tsx', 'mts', 'cts', 'js', 'mjs', 'cjs'].includes(f.ext));
    if (!files.length) {
      return `_No source files found under \`${root}\` — nothing to scan for bundle hints._`;
    }

    const present = new Set(files.map((f) => path.join(root, f.path)));
    const heavyFiles = new Map<string, number>();
    const heavySites = new Map<string, number>();
    const fanIn = new Map<string, number>();

    for (const f of files) {
      const specs = importSpecs(f.text ?? '');
      const dir = path.dirname(path.join(root, f.path));
      for (const spec of specs) {
        for (const heavy of HEAVY_MODULES) {
          if (heavy.forms.includes(spec)) {
            heavyFiles.set(heavy.label, (heavyFiles.get(heavy.label) ?? 0) + 1);
            heavySites.set(heavy.label, (heavySites.get(heavy.label) ?? 0) + 1);
          }
        }
        if (!isRelative(spec)) continue;
        const noJs = path.resolve(dir, spec).replace(/\.js$/, '');
        const candidates = [noJs + '.ts', noJs + '.tsx', noJs + '.mts', noJs, noJs + '/index.ts'];
        let hit: string | null = null;
        for (const c of candidates) if (present.has(c)) { hit = c; break; }
        if (!hit) continue;
        const id = path.relative(root, hit).replaceAll('\\', '/').replace(/\.tsx?$/, '');
        fanIn.set(id, (fanIn.get(id) ?? 0) + 1);
      }
    }

    const lines: string[] = [];
    lines.push('### Bundle hints');
    lines.push('');

    lines.push('#### Heavy builtin imports');
    lines.push('');
    lines.push('| module | files importing | import sites |');
    lines.push('| --- | --- | --- |');
    for (const heavy of HEAVY_MODULES) {
      lines.push(`| ${heavy.label} | ${heavyFiles.get(heavy.label) ?? 0} | ${heavySites.get(heavy.label) ?? 0} |`);
    }
    lines.push('');

    const top = [...fanIn.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10);
    lines.push('#### Relative fan-in (top 10 most-imported local files)');
    lines.push('');
    if (!top.length) {
      lines.push('_No relative imports found — the codebase has no local module edges._');
    } else {
      lines.push('| file | fan-in |');
      lines.push('| --- | --- |');
      for (const [id, count] of top) lines.push(`| \`${id}\` | ${count} |`);
    }
    lines.push('');
    lines.push(
      `_Scanned ${files.length} source files under \`${root}\`: heavy builtin adoption and local fan-in concentrate payload — split import sites if any single file dominates._`,
    );
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'metrics-bundle-hints',
  name: 'Bundle Hints',
  category: 'report',
  description: 'Adds a bundle-hints section to the report: heavy builtin import adoption per module and a top-10 fan-in table of the most-imported local files.',
  keywords: ['bundle', 'imports', 'fan-in', 'metrics', 'report', 'payload'],
  features: [
    { id: 'metrics-bundle-hints:heavy-imports', name: 'Heavy imports', description: 'Counts files and import sites pulling node:crypto and node:fs/promises (both node: prefixed and bare forms) across all scanned sources.', kind: 'report' },
    { id: 'metrics-bundle-hints:fanin-table', name: 'Fan-in table', description: 'Every resolved relative import increments the target file\'s fan-in; the markdown table ranks local files by how many other modules import them.', kind: 'report' },
    { id: 'metrics-bundle-hints:top10', name: 'Top 10', description: 'Only the ten most-imported files are listed (ties broken alphabetically) to keep the section focused on real coupling hotspots.', kind: 'report' },
    { id: 'metrics-bundle-hints:section-render', name: 'Section render', description: 'Everything is computed lazily inside render() — register() stays cheap, no I/O happens until the report is actually generated, and an empty codebase renders a graceful note.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(bundleHints);
  },
};

export default m;
