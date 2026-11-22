import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-badge-gen — `ta docs-badge` writes a SET of endpoint-free static SVG
 * badges into .ta/badges/ (version, license, node engine, plus an optional
 * custom one from --label/--value/--color) and a badges.md embed snippet
 * referencing the local files — no shields.io URL is ever generated.
 * Command name is `docs-badge` (not `badge`) because the report category
 * already registers `ta badge` and the registry rejects duplicate names.
 */

const COLORS: Record<string, string> = {
  ok: '#2ea44f',
  info: '#007ec6',
  warn: '#dfb317',
  fail: '#e05d44',
  neutral: '#4c4c4c',
  purple: '#8a2be2',
};

function color(raw: string): string {
  const named = COLORS[raw.toLowerCase()];
  if (named) return named;
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw;
  return COLORS.info!;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const width = (s: string): number => Math.max(30, Math.round(s.length * 6.6 + 12));

/** Flat badge: crisp two-tone rects, rounded via clip, centered 11px Verdana. */
function flatBadge(label: string, value: string, fill: string): string {
  const lw = width(label);
  const vw = width(value);
  const total = lw + vw;
  const cx = (w: number, offset: number): number => offset + Math.round(w / 2);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}">`,
    `  <title>${esc(label)}: ${esc(value)}</title>`,
    `  <clipPath id="c"><rect width="${total}" height="20" rx="3" fill="#fff"/></clipPath>`,
    '  <g clip-path="url(#c)" shape-rendering="crispEdges">',
    `    <rect width="${lw}" height="20" fill="#4c4c4c"/>`,
    `    <rect x="${lw}" width="${vw}" height="20" fill="${esc(fill)}"/>`,
    '  </g>',
    '  <g fill="#fff" font-family="Verdana,Geneva,sans-serif" font-size="11" text-anchor="middle">',
    `    <text x="${cx(lw, 0)}" y="14">${esc(label)}</text>`,
    `    <text x="${cx(vw, lw)}" y="14">${esc(value)}</text>`,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

interface Pkg { name: string; version: string; license: string; node: string }

async function readPkg(root: string): Promise<Pkg | null> {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    const engines = pkg.engines as Record<string, unknown> | undefined;
    return {
      name: typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name : 'unnamed',
      version: typeof pkg.version === 'string' && pkg.version !== '' ? pkg.version : '0.0.0',
      license: typeof pkg.license === 'string' && pkg.license !== '' ? pkg.license : 'unknown',
      node: typeof engines?.node === 'string' ? engines.node : '>=18',
    };
  } catch {
    return null;
  }
}

const badgeCommand: CommandSpec = {
  name: 'docs-badge',
  summary: 'Write a set of endpoint-free flat SVG badges (version/license/node/custom) to .ta/badges/ plus a badges.md embed snippet.',
  description:
    'Reads name, version, license, and engines.node from package.json and renders one flat SVG per fact (crisp two-tone rects, 11px Verdana, rounded via clipPath) into .ta/badges/ — version.svg, license.svg, node.svg — plus a custom badge when --label/--value/--color are given (--version overrides the read value). A badges.md snippet references each badge by local path so READMEs never depend on an external badge endpoint.',
  usage: 'ta docs-badge [--label <text> --value <text> --color <ok|info|warn|fail|neutral|#hex>] [--version <v>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const pkg = await readPkg(ctx.config.root);
      if (pkg === null) {
        ctx.log.error('docs-badge: no readable package.json at the project root — cannot derive badges');
        return 2;
      }
      const flag = (k: string): string | null => (typeof args.flags[k] === 'string' && (args.flags[k] as string) !== '' ? (args.flags[k] as string) : null);
      const version = flag('version') ?? pkg.version;
      const colorRaw = flag('color') ?? 'info';

      const badges: Array<{ file: string; svg: string; label: string; value: string }> = [
        { file: 'version.svg', svg: flatBadge('version', version, color('ok')), label: 'version', value: version },
        { file: 'license.svg', svg: flatBadge('license', pkg.license, color('neutral')), label: 'license', value: pkg.license },
        { file: 'node.svg', svg: flatBadge('node', pkg.node, color('info')), label: 'node', value: pkg.node },
      ];
      const label = flag('label');
      const value = flag('value');
      if (label !== null && value !== null) {
        badges.push({ file: 'custom.svg', svg: flatBadge(label, value, color(colorRaw)), label, value });
      }

      const dir = path.join(ctx.config.artifactsDir, 'badges');
      await fsp.mkdir(dir, { recursive: true });
      for (const b of badges) await fsp.writeFile(path.join(dir, b.file), b.svg, 'utf8');

      const rel = path.join(path.basename(ctx.config.artifactsDir), 'badges');
      const md: string[] = [`# Badges — ${pkg.name} (endpoint-free)`, '', '_Static SVGs rendered by `ta docs-badge`; referenced by local path, never a third-party badge endpoint._', ''];
      for (const b of badges) md.push(`- **${b.label}:** ${b.value} — embed \`![${b.label}](${rel}/${b.file})\``);
      md.push('');
      await fsp.writeFile(path.join(dir, 'badges.md'), md.join('\n') + '\n', 'utf8');

      ctx.log.table(badges.map((b) => ({ badge: b.label, value: b.value, file: path.join(rel, b.file) })));
      ctx.log.info(`docs-badge: ${badges.length} static badges -> ${path.join(rel, 'badges.md')} embeds local files only`);
      return 0;
    } catch (err) {
      ctx.log.error(`docs-badge: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-badge-gen',
  name: 'Badge Gen',
  category: 'docs',
  description: 'Generates endpoint-free static SVG badges for version, license, node engine, and custom labels into .ta/badges/, with a badges.md embed snippet that only references local files.',
  keywords: ['badge', 'svg', 'static', 'readme', 'endpoint-free'],
  features: [
    { id: 'docs-badge-gen:flat-style', name: 'Flat style', description: 'Each badge is a hand-built flat SVG: crisp two-tone rects (grey label, colored value) rounded by a clipPath, 11px Verdana text, 20px height.', kind: 'generator' },
    { id: 'docs-badge-gen:colors', name: 'Palette colors', description: '--color accepts named palette entries (ok, info, warn, fail, neutral, purple) or raw #rrggbb; invalid input falls back to info blue.', kind: 'utility' },
    { id: 'docs-badge-gen:version', name: 'Version badge', description: 'The version badge defaults to package.json version (overridable with --version); license and node engine badges come from the same read, and a missing package.json exits 2 with a clear error.', kind: 'command' },
    { id: 'docs-badge-gen:endpoint-free', name: 'Endpoint-free', description: 'Every embed in badges.md references a local .ta/badges/<name>.svg path — READMEs render offline with no third-party badge service dependency.', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(badgeCommand);
    } catch {
      ctx.log.warn('docs-badge-gen: command registration failed — skipping');
    }
  },
};

export default m;
