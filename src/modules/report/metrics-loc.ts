import type { Module, ReporterSection } from '../../types.js';
import { humanBytes } from '../../util.js';

type AnalysisFiles = {
  total?: number;
  code?: number;
  typescript?: number;
  javascript?: number;
  bytes?: number;
  lines?: number;
};

const locSection: ReporterSection = {
  id: 'metrics-loc',
  title: 'Lines of code',
  order: 500,
  description: 'LOC table (JS vs TS file counts and share, total lines, average density) from the analyze artifact, with a missing-artifact note.',
  render: (rctx): string => {
    const analysis = rctx.artifacts.analysis as { files?: AnalysisFiles; exports?: { functions?: number; classes?: number; values?: number } } | undefined;
    if (!analysis || !analysis.files) {
      return '_No analysis artifact — run `ta analyze` to fill the lines-of-code table._';
    }
    const files = analysis.files;
    const ts = files.typescript ?? 0;
    const js = files.javascript ?? 0;
    const codeTotal = ts + js;
    const share = (n: number): string => (codeTotal ? `${Math.round((n / codeTotal) * 100)}%` : '0%');
    const lines = files.lines ?? 0;
    const totalFiles = files.total ?? 0;
    const avg = totalFiles ? Math.round(lines / totalFiles) : 0;

    const lines_: string[] = [];
    lines_.push('### Lines of code');
    lines_.push('');
    lines_.push('| language | files | share of code |');
    lines_.push('| --- | --- | --- |');
    lines_.push(`| TypeScript | ${ts} | ${share(ts)} |`);
    lines_.push(`| JavaScript | ${js} | ${share(js)} |`);
    lines_.push(`| (non-code assets) | ${Math.max(0, totalFiles - codeTotal)} | — |`);
    lines_.push('');
    lines_.push(`- **total lines: ${lines}** across ${totalFiles} files (${avg} lines/file average)`);
    lines_.push(`- on-disk footprint: ${humanBytes(files.bytes ?? 0)} of source`);
    const exports = analysis.exports;
    if (exports) {
      lines_.push(
        `- export surface: ${exports.functions ?? 0} functions, ${exports.classes ?? 0} classes, ${exports.values ?? 0} values`,
      );
    }
    lines_.push('');
    lines_.push('_Source: .ta/analysis.json (produced by `ta analyze`)._');
    return lines_.join('\n');
  },
};

const m: Module = {
  id: 'metrics-loc',
  name: 'LOC Metrics',
  category: 'report',
  description: 'Adds a lines-of-code table to the report: JS vs TS file counts and share, total lines, average density, and export surface from the analyze artifact.',
  keywords: ['loc', 'lines', 'metrics', 'analysis', 'report'],
  features: [
    { id: 'metrics-loc:loc-table', name: 'LOC table', description: 'Renders a markdown table of language file counts with computed shares plus non-code assets as a separate row.', kind: 'report' },
    { id: 'metrics-loc:js-ts-split', name: 'JS/TS split', description: 'Typescript and javascript file counts (and their percentage of code files) come straight from analysis.files, showing migration progress at a glance.', kind: 'report' },
    { id: 'metrics-loc:lines-total', name: 'Total lines', description: 'Reports total lines, lines-per-file average, and the on-disk byte footprint in human units, bolded as the headline number.', kind: 'report' },
    { id: 'metrics-loc:missing-note', name: 'Missing-artifact note', description: 'When analysis.json is absent the section renders a single italic note telling the reader to run `ta analyze` instead of crashing the report.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(locSection);
  },
};

export default m;
