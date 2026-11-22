import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * docs-glossary — a report section that harvests term definitions from
 * README.md and docs markdown (`- **Term**: definition` bullets, or `###`
 * headings under a Glossary section), groups entries alphabetically with
 * letter anchors, links each term to the files where it is used, and
 * crosslinks definitions that mention other glossary terms.
 */

interface Term {
  name: string;
  key: string;
  definition: string;
  source: string;
}

const BULLET_DEF = /^[-*]\s+\*\*(.+?)\*\*\s*[:—-]\s*(.+)$/;
const GLOSSARY_HEADING = /^##\s+glossary\s*$/i;
const TERM_HEADING = /^###\s+(.+)$/;

async function collectMdFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  try {
    await fsp.access(path.join(root, 'README.md'));
    files.push(path.join(root, 'README.md'));
  } catch { /* README optional */ }
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.ta') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) files.push(p);
    }
  };
  await walk(path.join(root, 'docs'));
  return files;
}

function parseTerms(text: string, file: string): Term[] {
  const found: Term[] = [];
  const lines = text.split('\n');
  let inGlossary = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^#\s/.test(line)) inGlossary = false;
    if (GLOSSARY_HEADING.test(line.trim())) inGlossary = true;
    const bullet = BULLET_DEF.exec(line.trim());
    if (bullet) {
      found.push({ name: (bullet[1] ?? '').trim(), key: (bullet[1] ?? '').toLowerCase(), definition: (bullet[2] ?? '').trim(), source: file });
      continue;
    }
    if (inGlossary && TERM_HEADING.test(line)) {
      const name = (TERM_HEADING.exec(line)?.[1] ?? '').replace(/[*_`]/g, '').trim();
      const def: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j] ?? '';
        if (/^#{1,6}\s+/.test(l) || l.trim() === '') { if (def.length > 0) break; continue; }
        def.push(l.trim());
      }
      if (name !== '' && def.length > 0) found.push({ name, key: name.toLowerCase(), definition: def.join(' ').slice(0, 240), source: file });
    }
  }
  return found;
}

async function usageFiles(term: Term, files: Array<{ file: string; text: string }>): Promise<string[]> {
  const re = new RegExp(`\\b${term.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
  const hits: string[] = [];
  for (const f of files) {
    if (hits.length >= 5) break;
    if (re.test(f.text)) hits.push(f.file);
  }
  return hits;
}

function relatedTerms(term: Term, all: Term[]): Term[] {
  const def = term.definition.toLowerCase();
  return all.filter((o) => o.key !== term.key && def.includes(o.name.toLowerCase())).slice(0, 3);
}

const glossarySection: ReporterSection = {
  id: 'docs-glossary',
  title: 'Glossary',
  order: 700,
  description: 'Term definitions harvested from markdown (bullet definitions and Glossary sections), alphabetized with usage links and term crosslinks.',
  render: async (rctx): Promise<string> => {
    try {
      const mdFiles = await collectMdFiles(rctx.projectRoot);
      const loaded: Array<{ file: string; text: string }> = [];
      for (const f of mdFiles) loaded.push({ file: path.relative(rctx.projectRoot, f).split(path.sep).join('/'), text: await fsp.readFile(f, 'utf8') });
      const terms = new Map<string, Term>();
      for (const f of loaded) {
        for (const t of parseTerms(f.text, f.file)) {
          if (!terms.has(t.key)) terms.set(t.key, t);
        }
      }
      if (terms.size === 0) {
        return '_No glossary terms found — add `- **Term**: definition` bullets or a `## Glossary` section with `### Term` headings to README/docs and re-run._\n';
      }
      const all = [...terms.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
      const out: string[] = [];
      out.push('### Glossary', '');
      out.push(`_${all.length} terms harvested from ${loaded.length} markdown file(s): bullet definitions (\`- **Term**: …\`) and Glossary sections._`, '');
      let letter = '';
      for (const t of all) {
        const first = t.name.slice(0, 1).toUpperCase();
        if (first !== letter) {
          letter = first;
          out.push(`#### ${letter}`, '');
        }
        out.push(`- **${t.name}** — ${t.definition.replace(/\s+/g, ' ').slice(0, 200)}`);
        const usages = await usageFiles(t, loaded);
        if (usages.length > 0) out.push(`  _used in:_ ${usages.map((u) => `\`${u}\``).join(', ')}`);
        const related = relatedTerms(t, all);
        if (related.length > 0) out.push(`  _see also:_ ${related.map((r) => `**${r.name}**`).join(', ')}`);
      }
      out.push('');
      return out.join('\n');
    } catch (err) {
      return `_Glossary unavailable: ${err instanceof Error ? err.message : String(err)}_\n`;
    }
  },
};

const m: Module = {
  id: 'docs-glossary',
  name: 'Glossary',
  category: 'docs',
  description: 'Adds a glossary to the report: term definitions harvested from README/docs markdown, alphabetized with letter groups, usage links per term, and crosslinks between related definitions.',
  keywords: ['glossary', 'terms', 'definitions', 'docs'],
  features: [
    { id: 'docs-glossary:terms', name: 'Term harvest', description: 'Collects `- **Term**: definition` bullets and `### Term` headings under any `## Glossary` section across README.md and docs markdown; the first definition wins and duplicates are dropped.', kind: 'report' },
    { id: 'docs-glossary:defines', name: 'Definitions', description: 'Each term carries its definition text (trimmed to 240 chars for heading-style entries) and the source file it was harvested from.', kind: 'report' },
    { id: 'docs-glossary:links', name: 'Usage links', description: 'Every term is matched (word-boundary, case-insensitive) against all scanned markdown to list up to five files where the term is actually used.', kind: 'utility' },
    { id: 'docs-glossary:render', name: 'Alphabetical render', description: 'Entries render alphabetically under A-Z letter headings with definition, usage links, and a see-also line for definitions that mention other glossary terms.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(glossarySection);
    } catch {
      ctx.log.warn('docs-glossary: reporter registration failed — skipping');
    }
  },
};

export default m;
