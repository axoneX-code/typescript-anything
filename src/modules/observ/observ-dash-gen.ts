import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * observ-dash-gen — status dashboard. `ta report` renders a markdown dashboard
 * (ASCII bars) and writes .ta/dashboard.svg with three stroke-dasharray arc
 * gauges — gate pass ratio, TypeScript share of code files, and registry
 * density. The dashboard is refreshed from the live artifacts on every
 * report run; missing artifacts render grey "n/a" gauges instead of crashing.
 */

interface Gauge {
  label: string;
  ratio: number | null;      // null = no data (grey)
  value: string;
}

function colorFor(ratio: number | null): string {
  if (ratio === null) return '#9f9f9f';
  if (ratio >= 0.8) return '#2e9e5b';
  if (ratio >= 0.5) return '#d9a017';
  return '#d24d4d';
}

function asciiBar(ratio: number | null, width = 14): string {
  if (ratio === null) return `[${'·'.repeat(width)}] n/a`;
  const filled = Math.round(Math.max(0, Math.min(1, ratio)) * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}] ${Math.round(Math.max(0, Math.min(1, ratio)) * 100)}%`;
}

function gaugeSvg(cx: number, cy: number, r: number, g: Gauge): string {
  const circumference = 2 * Math.PI * r;
  const dash = g.ratio === null ? 0 : circumference * Math.max(0, Math.min(1, g.ratio));
  return [
    '  <g>',
    `    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#e8e8e8" stroke-width="10"/>`,
    `    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${colorFor(g.ratio)}" stroke-width="10" stroke-linecap="round" stroke-dasharray="${dash.toFixed(1)} ${circumference.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>`,
    `    <text x="${cx}" y="${cy + 8}" text-anchor="middle" font-family="monospace" font-size="20" fill="#333">${g.value}</text>`,
    `    <text x="${cx}" y="${cy + r + 24}" text-anchor="middle" font-family="Verdana,sans-serif" font-size="11" fill="#777">${g.label}</text>`,
    '  </g>',
  ].join('\n');
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const m: Module = {
  id: 'observ-dash-gen',
  name: 'Dashboard Gen',
  category: 'observ',
  description: 'Renders a status dashboard on every report run — a markdown table of ASCII gauges plus an SVG file with three arc gauges (gate pass ratio, TypeScript share, registry density) refreshed from the live artifacts.',
  keywords: ['dashboard', 'svg', 'gauges', 'status', 'observability'],
  features: [
    { id: 'observ-dash-gen:md-dashboard', name: 'Markdown dashboard', description: 'Report section with one row per gauge: label, ASCII bar and human value (e.g. "18/25 checks"), plus a missing-data note when artifacts are absent.', kind: 'report' },
    { id: 'observ-dash-gen:svg-gauges', name: 'SVG gauges', description: 'Writes .ta/dashboard.svg with three stroke-dasharray arc gauges (rounded caps, monospace value text, Verdana labels); color thresholds are green >= 80%, amber >= 50%, red below, grey for no data.', kind: 'generator' },
    { id: 'observ-dash-gen:ascii-bars', name: 'ASCII bars', description: 'Each gauge renders a 14-slot ASCII bar (# filled, - empty, middle dots for n/a) with the rounded percentage, so the dashboard survives plain-text reports.', kind: 'report' },
    { id: 'observ-dash-gen:refresh-stamp', name: 'Refresh stamp', description: 'Every render regenerates gauges from the current gate/analysis/registry artifacts and stamps the generatedAt time — the dashboard is never a stale cached file.', kind: 'report' },
  ],
  register(ctx) {
    const svgFile = path.join(ctx.config.artifactsDir, 'dashboard.svg');
    const section: ReporterSection = {
      id: 'observ-dash-gen',
      title: 'Status dashboard',
      order: 870,
      description: 'ASCII gauge table plus .ta/dashboard.svg, refreshed from live artifacts on every report.',
      render: async (rctx) => {
        try {
          const gate = rctx.artifacts.gate;
          let passRatio: number | null = null;
          let gateValue = 'n/a';
          if (gate && Array.isArray(gate.checks) && gate.checks.length > 0) {
            const pass = gate.checks.filter((c) => c.status === 'pass').length;
            passRatio = pass / gate.checks.length;
            gateValue = `${pass}/${gate.checks.length} checks`;
          }
          const analysis = rctx.artifacts.analysis as { files?: { typescript?: number; javascript?: number } } | undefined;
          const ts = analysis?.files?.typescript ?? 0;
          const js = analysis?.files?.javascript ?? 0;
          let tsRatio: number | null = null;
          let tsValue = 'n/a';
          if (ts + js > 0) {
            tsRatio = ts / (ts + js);
            tsValue = `${ts}/${ts + js} code files`;
          }
          const density = rctx.stats.modules > 0 ? rctx.stats.features / rctx.stats.modules : 0;
          const gauges: Gauge[] = [
            { label: 'gate pass', ratio: passRatio, value: gateValue },
            { label: 'typescript share', ratio: tsRatio, value: tsValue },
            { label: 'registry density', ratio: Math.min(1, density / 6), value: `${density.toFixed(1)} feats/module` },
          ];
          const svg = [
            `<svg xmlns="http://www.w3.org/2000/svg" width="480" height="170" viewBox="0 0 480 170" role="img" aria-label="ta status dashboard">`,
            `  <title>${xmlEsc('ta status dashboard')}</title>`,
            gauges.map((g, i) => gaugeSvg(90 + i * 150, 70, 42, g)).join('\n'),
            '</svg>',
            '',
          ].join('\n');
          await fsp.mkdir(path.dirname(svgFile), { recursive: true });
          const tmp = `${svgFile}.tmp-${process.pid}-${Date.now()}`;
          await fsp.writeFile(tmp, svg, 'utf8');
          await fsp.rename(tmp, svgFile);

          const out = [
            '### Status dashboard',
            '',
            `- refreshed: ${new Date().toISOString()} — regenerated from live artifacts on every \`ta report\``,
            '',
            '| gauge | ascii | value |',
            '| --- | --- | --- |',
            ...gauges.map((g) => `| ${g.label} | ${asciiBar(g.ratio)} | ${g.value} |`),
            '',
            `- SVG gauges: .ta/dashboard.svg (arc gauges, color-coded)`,
            `- sources: gate.json checks, analysis.json file counts, live registry stats`,
            '',
          ];
          return out.join('\n');
        } catch (err) {
          return `_Dashboard generation failed: ${err instanceof Error ? err.message : String(err)}_`;
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
