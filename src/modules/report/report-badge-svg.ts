import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { atomicWrite } from '../../util.js';

/** Named shields.io palette (plus raw #hex passthrough). */
const COLORS: Record<string, string> = {
  brightgreen: '#4c1f00',
  green: '#97ca00',
  yellowgreen: '#a4a61d',
  yellow: '#dfb317',
  orange: '#fe7d37',
  red: '#e05d44',
  blue: '#007ec6',
  purple: '#8a2be2',
  grey: '#555555',
  lightgrey: '#9f9f9f',
};

function resolveColor(raw: string): string {
  const named = COLORS[raw.toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-fA-F]{3,8}$/.test(raw)) return raw;
  return COLORS.blue!;
}

function xmlEsc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Width approximation: char count x 6.5px plus padding, floored at 24px. */
function partWidth(s: string): number {
  return Math.max(24, Math.round(s.length * 6.5 + 10));
}

function badgeSvg(label: string, value: string, color: string): string {
  const lw = partWidth(label);
  const vw = partWidth(value);
  const total = lw + vw;
  const height = 20;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="${height}" role="img" aria-label="${xmlEsc(label)}: ${xmlEsc(value)}">`,
    `  <title>${xmlEsc(label)}: ${xmlEsc(value)}</title>`,
    '  <linearGradient id="s" x2="0" y2="100%">',
    '    <stop offset="0" stop-color="#bbb" stop-opacity=".1"/>',
    '    <stop offset="1" stop-color="#bbb" stop-opacity=".1"/>',
    '  </linearGradient>',
    `  <clipPath id="r"><rect width="${total}" height="${height}" rx="3" fill="#fff"/></clipPath>`,
    '  <g clip-path="url(#r)">',
    `    <rect width="${lw}" height="${height}" fill="#555"/>`,
    `    <rect x="${lw}" width="${vw}" height="${height}" fill="${xmlEsc(color)}"/>`,
    '  </g>',
    `  <rect width="${total}" height="${height}" fill="url(#s)"/>`,
    '  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="110">',
    `    <text x="${Math.round(lw / 2)}" y="150" transform="scale(.1)" textLength="${lw * 10}">${xmlEsc(label)}</text>`,
    `    <text x="${(lw + Math.round(vw / 2)) * 10}" y="150" transform="scale(.1)" textLength="${vw * 10}">${xmlEsc(value)}</text>`,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

const badgeCommand: CommandSpec = {
  name: 'badge',
  summary: 'Write .ta/badge.svg — a shields.io-style flat badge (default shows live module/feature counts).',
  description:
    'Renders a two-field flat badge as hand-built SVG: a rounded rect clipped into a grey label part and a colored value part, texts centered per field, widths approximated as char count x 6.5px plus padding. With no flags, the badge shows the live registry module and feature counts. Colors accept the shields palette names or raw #hex.',
  usage: 'ta badge [--label <text>] [--value <text>] [--color <name|#hex>]',
  run: async (args, ctx: CliContext) => {
    const label = typeof args.flags.label === 'string' && args.flags.label ? args.flags.label : null;
    const value = typeof args.flags.value === 'string' && args.flags.value ? args.flags.value : null;
    const colorRaw = typeof args.flags.color === 'string' && args.flags.color ? args.flags.color : 'blue';

    let textLabel: string;
    let textValue: string;
    if (label !== null && value !== null) {
      textLabel = label;
      textValue = value;
    } else {
      const modules = ctx.app.registry.modules.length;
      const features = ctx.app.registry.features.length;
      textLabel = 'ta modules';
      textValue = `${modules} modules · ${features} features`;
    }

    const svg = badgeSvg(textLabel, textValue, resolveColor(colorRaw));
    const out = path.join(ctx.config.artifactsDir, 'badge.svg');
    await atomicWrite(out, svg);
    ctx.log.info(`.ta/badge.svg written — "${textLabel}: ${textValue}" (${svg.split('\n').length} lines of SVG)`);
    return 0;
  },
};

const m: Module = {
  id: 'report-badge-svg',
  name: 'Badge SVG',
  category: 'report',
  description: 'Emits a shields.io-style flat SVG status badge; with no arguments it renders the live module/feature registry counts.',
  keywords: ['badge', 'svg', 'shields', 'readme', 'status'],
  features: [
    { id: 'report-badge-svg:svg-emit', name: 'SVG emit', description: 'ta badge writes a self-contained flat SVG (clipPath rounded corners, gradient sheen, centered Verdana text) to .ta/badge.svg.', kind: 'command' },
    { id: 'report-badge-svg:shields-style', name: 'Shields style', description: 'The layout mimics shields.io flat badges: grey #555 label part, colored value part, rx=3 corners, 20px height, 6.5px-per-char width approximation.', kind: 'generator' },
    { id: 'report-badge-svg:count-defaults', name: 'Registry count defaults', description: 'Without --label/--value the badge defaults to "ta modules: <N> modules · <F> features" read live from ctx.app.registry.', kind: 'command' },
    { id: 'report-badge-svg:color-choices', name: 'Color choices', description: '--color accepts the shields palette (brightgreen, green, yellow, orange, red, blue, purple, grey, ...) or raw #hex; anything invalid falls back to blue.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(badgeCommand);
  },
};

export default m;
