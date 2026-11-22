import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-faq-gen — `ta faq` harvests question-shaped headings (and Q:-style
 * headings) from README.md and docs markdown, builds a numbered FAQ catalog
 * with stable anchors, crosslinks entries by shared keywords, and appends
 * search hints pointing at `ta features search` — written to
 * .ta/docs-faq.md.
 */

interface FaqEntry {
  slug: string;
  file: string;
  question: string;
  answer: string;
  keywords: string[];
}

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'is', 'are', 'was', 'do', 'does', 'did', 'for', 'in', 'on', 'with', 'can', 'how', 'what', 'why', 'when', 'which', 'who', 'that', 'this', 'these', 'those', 'it', 'its', 'my', 'our', 'your', 'me', 'you', 'we', 'i', 'there', 'be', 'been', 'will', 'should', 'would', 'from', 'at', 'by', 'as', 'not', 'no', 'yes', 'if', 'then', 'so', 'than', 'into', 'about']);

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'question';
}

function keywordsOf(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length >= 3 && !STOPWORDS.has(raw)) seen.add(raw);
  }
  return [...seen];
}

function isQuestionHeading(line: string): boolean {
  const h = line.replace(/^#{1,6}\s+/, '').trim();
  if (/^(?:Q|question|faq)\s*[:.]?\s+/i.test(h)) return true;
  return /\?\s*$/.test(h) && h.length > 8;
}

function extractFaqs(text: string, file: string): FaqEntry[] {
  const found: FaqEntry[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (!/^#{1,6}\s+/.test(line) || !isQuestionHeading(line)) continue;
    const question = line.replace(/^#{1,6}\s+/, '').replace(/^(?:Q|question|faq)\s*[:.]?\s+/i, '').trim();
    const body: string[] = [];
    let paras = 0;
    for (let j = i + 1; j < lines.length; j++) {
      const l = lines[j] ?? '';
      if (/^#{1,6}\s+/.test(l)) break;
      if (l.trim() === '') { if (body.length > 0) paras++; if (paras >= 2) break; continue; }
      if (!/^[-*]\s|^```/.test(l)) body.push(l.trim());
    }
    found.push({
      slug: `faq-${found.length + 1}-${slugify(question)}`,
      file,
      question,
      answer: body.join(' ').replace(/\s+/g, ' ').slice(0, 400),
      keywords: keywordsOf(question + ' ' + body.join(' ')),
    });
  }
  return found;
}

async function collectMdFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const pushIfMd = async (p: string): Promise<void> => {
    try {
      const st = await fsp.stat(p);
      if (st.isFile()) files.push(p);
    } catch { /* absent file is fine */ }
  };
  await pushIfMd(path.join(root, 'README.md'));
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

function crosslinks(entry: FaqEntry, all: FaqEntry[]): string[] {
  const scored = all
    .filter((o) => o.slug !== entry.slug)
    .map((o) => ({ o, shared: o.keywords.filter((k) => entry.keywords.includes(k)).length }))
    .filter((x) => x.shared > 0)
    .sort((x, y) => y.shared - x.shared)
    .slice(0, 3);
  return scored.map((x) => `[${x.o.question.slice(0, 60)}](#${x.o.slug}) (${x.shared} shared keywords)`);
}

const faqCommand: CommandSpec = {
  name: 'faq',
  summary: 'Harvest question headings from README/docs into .ta/docs-faq.md — anchors, keyword crosslinks, and search hints.',
  description:
    'Scans README.md and docs markdown for headings that end in a question mark or start with Q:/FAQ:, captures the first two paragraphs of each answer, and renders a numbered catalog where every entry has a stable faq-N-slug anchor, up to three crosslinks to entries sharing keywords, and a search-hint line feeding `ta features search`. Exits 0 even with an empty catalog (warning logged).',
  usage: 'ta faq',
  run: async (_args, ctx: CliContext): Promise<number> => {
    try {
      const mdFiles = await collectMdFiles(ctx.config.root);
      const faqs: FaqEntry[] = [];
      for (const f of mdFiles) faqs.push(...extractFaqs(await fsp.readFile(f, 'utf8'), f));
      const out: string[] = [];
      out.push(`# FAQ — ${new Date().toISOString()}`, '');
      out.push(`_Harvested from ${mdFiles.length} markdown file(s) by \`ta faq\` — ${faqs.length} question(s)._`, '');
      if (faqs.length === 0) {
        out.push('_No question-shaped headings found. Add headings that end with a question mark (or start with `Q:`) and re-run._', '');
      } else {
        out.push('| anchor | question | source |', '| --- | --- | --- |');
        for (const q of faqs) out.push(`| [${q.slug}](#${q.slug}) | ${q.question.replace(/\|/g, '/')} | ${path.relative(ctx.config.root, q.file)} |`);
        out.push('');
        for (const q of faqs) {
          out.push(`## ${q.slug}`, '');
          out.push(`**Q: ${q.question}**`, '');
          out.push(q.answer || '_No answer paragraphs under this heading yet._', '');
          const links = crosslinks(q, faqs);
          if (links.length > 0) {
            out.push('', '**Related:** ' + links.join(' · '), '');
          }
          out.push(`_Search hints:_ \`ta features search ${q.keywords.slice(0, 4).join(' ')}\` covers this entry's keywords (${q.keywords.slice(0, 8).join(', ')}${q.keywords.length > 8 ? ', …' : ''}).`, '');
        }
      }
      const outPath = path.join(ctx.config.artifactsDir, 'docs-faq.md');
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, out.join('\n') + '\n', 'utf8');
      ctx.log.info(`faq: ${faqs.length} question(s) from ${mdFiles.length} file(s) -> ${outPath}`);
      return 0;
    } catch (err) {
      ctx.log.error(`faq: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-faq-gen',
  name: 'FAQ Gen',
  category: 'docs',
  description: 'Builds a FAQ page from question-shaped headings in README/docs: a numbered catalog with stable anchors, keyword crosslinks between related questions, and per-entry search hints.',
  keywords: ['faq', 'questions', 'anchors', 'docs'],
  features: [
    { id: 'docs-faq-gen:catalog', name: 'Question catalog', description: 'Headings ending in ? or starting with Q:/FAQ: across README.md and docs markdown are collected with their first two answer paragraphs into a summary table.', kind: 'command' },
    { id: 'docs-faq-gen:anchors', name: 'Stable anchors', description: 'Every entry gets a faq-N-slug id derived from the question text, used by the catalog table and by crosslinks so ids survive regeneration.', kind: 'generator' },
    { id: 'docs-faq-gen:links', name: 'Crosslinks', description: 'Each entry links up to three related entries by shared stopword-filtered keywords, with the overlap count shown.', kind: 'generator' },
    { id: 'docs-faq-gen:search-hints', name: 'Search hints', description: 'Each entry prints its top keywords as a ready-to-run `ta features search ...` invocation for jumping from docs into the feature catalog.', kind: 'utility' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(faqCommand);
    } catch {
      ctx.log.warn('docs-faq-gen: command registration failed — skipping');
    }
  },
};

export default m;
