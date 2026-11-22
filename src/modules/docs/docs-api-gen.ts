import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-api-gen — `ta docs-api` extracts TSDoc comments from every .ts file
 * under src/ and renders a markdown API reference (.ta/docs-api.md) with YAML
 * frontmatter, a navigation sidebar of anchor links, and one section per
 * documented export (summary plus @param/@returns/@example/@deprecated tags).
 */

interface DocEntry {
  file: string;
  kind: string;
  name: string;
  signature: string;
  summary: string[];
  params: string[];
  returns: string[];
  examples: string[];
  deprecated: string[];
}

const TAGS = ['@param', '@returns', '@example', '@deprecated', '@see', '@since'] as const;

async function collectTsFiles(dir: string, out: string[]): Promise<void> {
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '.ta') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) await collectTsFiles(p, out);
    else if (e.isFile() && e.name.endsWith('.ts') && !e.name.endsWith('.d.ts')) out.push(p);
  }
}

/** Parse one comment body (delimiters already stripped) into a DocEntry. */
function parseComment(raw: string, sig: { kind: string; name: string; signature: string }, file: string): DocEntry {
  const lines = raw.split('\n').map((l) => l.replace(/^\s*\*?\s?/, '').trimEnd());
  const entry: DocEntry = { file, ...sig, summary: [], params: [], returns: [], examples: [], deprecated: [] };
  let current: 'summary' | 'params' | 'returns' | 'examples' | 'deprecated' = 'summary';
  for (const line of lines) {
    if (line.startsWith('@param')) { entry.params.push(line.slice(6).trim()); current = 'params'; }
    else if (line.startsWith('@returns')) { entry.returns.push(line.slice(8).trim()); current = 'returns'; }
    else if (line.startsWith('@example')) { entry.examples.push(line.slice(8).trim()); current = 'examples'; }
    else if (line.startsWith('@deprecated')) { entry.deprecated.push(line.slice(11).trim()); current = 'deprecated'; }
    else if (line.startsWith('@see') || line.startsWith('@since')) entry.summary.push(line); // informational tags fold into the summary
    else if (current === 'summary') entry.summary.push(line);
    else if (line !== '') entry[current].push(line);
  }
  return entry;
}

/** Find doc-comment + exported-declaration pairs in a source text. */
function extractEntries(text: string, file: string): DocEntry[] {
  const entries: DocEntry[] = [];
  const commentRe =
    /\/\*\*(?<body>[\s\S]*?)\*\/\s*\n\s*(?<decl>export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?<kind>function|class|interface|type|const|enum)\s+(?<name>[A-Za-z0-9_$]+)[^\n]*)/g;
  let m: RegExpExecArray | null;
  while ((m = commentRe.exec(text)) !== null) {
    const g = m.groups ?? {};
    const signature = (g.decl ?? '').trim().replace(/\s+/g, ' ');
    entries.push(
      parseComment(g.body ?? '', { kind: g.kind ?? 'unknown', name: g.name ?? 'anonymous', signature }, file),
    );
  }
  return entries;
}

function renderApi(entries: DocEntry[], root: string): string {
  const byFile = new Map<string, DocEntry[]>();
  for (const e of entries) {
    const key = path.relative(root, e.file).split(path.sep).join('/');
    const bucket = byFile.get(key) ?? [];
    bucket.push(e);
    byFile.set(key, bucket);
  }
  const out: string[] = [];
  out.push('---', 'id: api-reference', `generated: ${new Date().toISOString()}`, `exports: ${entries.length}`, '---', '');
  out.push('# API reference', '');
  out.push(`_Extracted from TSDoc comments in \`src/**/*.ts\` by \`ta docs-api\` — ${entries.length} documented exports._`, '');
  out.push('## Navigation', '');
  for (const e of entries) out.push(`- [\`${e.name}\`](#${e.name.toLowerCase()}) — ${e.kind}`);
  out.push('');
  for (const [file, group] of [...byFile.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    out.push(`## Source: \`${file}\``, '');
    for (const e of group) {
      out.push(`## ${e.name}`, '');
      out.push(`> \`${e.signature.slice(0, 160)}\``, '');
      const summary = e.summary.filter((s) => s !== '');
      out.push(summary.join(' ') || '_No summary — add a first line to the TSDoc comment._', '');
      for (const d of e.deprecated) out.push(`> **DEPRECATED:** ${d}`, '');
      if (e.params.length > 0) {
        out.push('**Parameters**', '');
        for (const p of e.params) {
          const sep = p.indexOf(' - ');
          const name = sep >= 0 ? p.slice(0, sep) : p;
          const rest = sep >= 0 ? p.slice(sep + 3) : '';
          out.push(`- \`${name}\` — ${rest}`);
        }
        out.push('');
      }
      if (e.returns.length > 0) out.push(`**Returns:** ${e.returns.join(' ')}`, '');
      for (const ex of e.examples) out.push(`**Example:** ${ex}`, '');
    }
  }
  out.push('');
  return out.join('\n');
}

const apiCommand: CommandSpec = {
  name: 'docs-api',
  summary: 'Extract TSDoc comments from src/**/*.ts into .ta/docs-api.md (frontmatter + nav + per-export sections).',
  description:
    'Walks src/ (skipping node_modules, dist, .ta, .d.ts), pairs each doc comment with the exported declaration that follows it, parses TSDoc tags (@param, @returns, @example, @deprecated), and renders a markdown API reference with YAML frontmatter and an anchor-link navigation sidebar.',
  usage: 'ta docs-api',
  run: async (_args, ctx: CliContext): Promise<number> => {
    try {
      const srcDir = path.join(ctx.config.root, 'src');
      const files: string[] = [];
      await collectTsFiles(srcDir, files);
      if (files.length === 0) {
        ctx.log.error('docs-api: no .ts files under src/ — nothing to document');
        return 2;
      }
      const entries: DocEntry[] = [];
      for (const f of files) {
        const text = await fsp.readFile(f, 'utf8');
        entries.push(...extractEntries(text, f));
      }
      const md = renderApi(entries, ctx.config.root);
      const outPath = path.join(ctx.config.artifactsDir, 'docs-api.md');
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, md + '\n', 'utf8');
      ctx.log.info(`docs-api: ${entries.length} documented exports from ${files.length} files -> ${outPath}`);
      if (entries.length === 0) ctx.log.warn('docs-api: no TSDoc comments found — reference rendered with zero entries');
      return 0;
    } catch (err) {
      ctx.log.error(`docs-api: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-api-gen',
  name: 'API Docs',
  category: 'docs',
  description: 'Generates a markdown API reference from TSDoc comments in src/: YAML frontmatter, an anchor navigation sidebar, and per-export sections with parsed @-tags.',
  keywords: ['tsdoc', 'api', 'reference', 'markdown', 'docs'],
  features: [
    { id: 'docs-api-gen:extract', name: 'TSDoc extract', description: 'Pairs each doc comment with the exported declaration that follows it (function, class, interface, type, const, enum) across every src/**/*.ts file.', kind: 'command' },
    { id: 'docs-api-gen:render', name: 'Markdown render', description: 'Renders one section per export: quoted signature line, joined summary paragraph, @param bullets, @returns, @example, and @deprecated callouts.', kind: 'generator' },
    { id: 'docs-api-gen:nav', name: 'Navigation sidebar', description: 'A Navigation section lists every documented export as an anchor link (#name), grouped and sorted per source file.', kind: 'generator' },
    { id: 'docs-api-gen:frontmatter', name: 'YAML frontmatter', description: 'Emits an id/generated/exports YAML header so static site generators can consume the reference directly.', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(apiCommand);
    } catch {
      ctx.log.warn('docs-api-gen: command registration failed — skipping');
    }
  },
};

export default m;
