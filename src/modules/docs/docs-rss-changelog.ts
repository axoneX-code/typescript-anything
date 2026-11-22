import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-rss-changelog — `ta rss` turns the project changelog into two static
 * feeds in .ta/: feed.atom.xml and feed.rss.xml. Version sections
 * (`## 1.2.3 — 2024-10-01` style) become entries with content-stable sha1
 * guids (tag: URIs), RFC 822 pubDates for RSS, ISO 8601 updated stamps for
 * Atom, and links derived from package.json repository/homepage.
 */

interface Entry {
  version: string;
  date: string;
  items: string[];
  guid: string;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function sha1(s: string): string {
  return createHash('sha1').update(s).digest('hex');
}

function isoToRfc822(date: string): string {
  const d = new Date(`${date.length === 7 ? `${date}-01` : date}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) {
    const now = new Date();
    return `${DAYS[now.getUTCDay()]}, ${now.getUTCDate()} ${MONTHS[now.getUTCMonth()]} ${now.getUTCFullYear()} ${String(now.getUTCHours()).padStart(2, '0')}:${String(now.getUTCMinutes()).padStart(2, '0')}:00 GMT`;
  }
  return `${DAYS[d.getUTCDay()]}, ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} 00:00:00 GMT`;
}

function parseChangelog(text: string, project: string): Entry[] {
  const entries: Array<{ version: string; date: string; items: string[] }> = [];
  const lines = text.split('\n');
  let current: { version: string; date: string; items: string[] } | null = null;
  for (const line of lines) {
    const h = /^##\s+(?:\[([^\]]+)\]|v?([0-9][\w.\-]*))\s*[—–-]\s*(\d{4}-\d{2}(?:-\d{2})?)/.exec(line);
    if (h) {
      current = { version: h[1] ?? h[2] ?? 'unknown', date: h[3] ?? '', items: [] };
      entries.push(current);
      continue;
    }
    if (current === null) continue;
    const item = /^[-*]\s+(.+)$/.exec(line.trim());
    if (item) current.items.push(item[1]?.trim() ?? '');
  }
  return entries.map((e) => ({ ...e, guid: `tag:${project},${e.date}:${e.version}#${sha1(`${e.version}:${e.items.join('|')}`).slice(0, 12)}` }));
}

async function readSource(root: string): Promise<{ text: string; file: string } | null> {
  const candidates = ['CHANGELOG.md', 'CHANGELOG-GENERATED.md', path.join('.ta', 'docs-changelog.md')];
  for (const c of candidates) {
    try {
      return { text: await fsp.readFile(path.join(root, c), 'utf8'), file: c };
    } catch { /* try next candidate */ }
  }
  return null;
}

function atomFeed(name: string, home: string, entries: Entry[]): string {
  const updated = entries[0]?.date ?? new Date().toISOString().slice(0, 10);
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${xml(`${name} changelog`)}</title>
  <id>tag:${name},feed:${sha1(`${name}:${entries.length}`).slice(0, 12)}</id>
  <updated>${updated}T00:00:00Z</updated>
${home ? `  <link rel="alternate" href="${xml(home)}"/>\n` : ''}${entries
    .map(
      (e) => `  <entry>
    <title>${xml(`version ${e.version}`)}</title>
    <id>${xml(e.guid)}</id>
    <updated>${e.date}T00:00:00Z</updated>
${home ? `    <link rel="alternate" href="${xml(home)}"/>\n` : ''}    <summary>${xml(`${e.items.length} change(s): ${e.items.slice(0, 3).join('; ')}`)}</summary>
    <content type="text">${xml(e.items.map((i) => `- ${i}`).join('\n') || 'no items')}</content>
  </entry>`,
    )
    .join('\n')}
</feed>
`;
}

function rssFeed(name: string, home: string, desc: string, entries: Entry[]): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
<channel>
  <title>${xml(`${name} changelog`)}</title>
${home ? `  <link>${xml(home)}</link>\n` : ''}  <description>${xml(desc)}</description>
  <generator>ta rss</generator>
${entries
    .map(
      (e) => `  <item>
    <title>${xml(`version ${e.version}`)}</title>
    <guid isPermaLink="false">${xml(e.guid)}</guid>
    <pubDate>${isoToRfc822(e.date)}</pubDate>
    <description>${xml(e.items.map((i) => `- ${i}`).join('\n') || 'no items')}</description>
  </item>`,
    )
    .join('\n')}
</channel>
</rss>
`;
}

const rssCommand: CommandSpec = {
  name: 'rss',
  summary: 'Emit .ta/feed.atom.xml and .ta/feed.rss.xml from the project changelog (versions as entries, sha1 guids, valid dates).',
  description:
    'Reads CHANGELOG.md (falling back to CHANGELOG-GENERATED.md then .ta/docs-changelog.md), parses `## [version] — date` sections and their bullet items, and renders both an Atom feed and an RSS 2.0 feed: entries carry content-stable tag: guids (sha1 of version+items, so regenerating is idempotent), RFC 822 pubDates in RSS, ISO 8601 updated stamps in Atom, and links taken from package.json homepage/repository.',
  usage: 'ta rss',
  run: async (_args, ctx: CliContext): Promise<number> => {
    try {
      const source = await readSource(ctx.config.root);
      if (source === null) {
        ctx.log.error('rss: no CHANGELOG.md / CHANGELOG-GENERATED.md / .ta/docs-changelog.md found — nothing to feed');
        return 2;
      }
      let name = 'typescript-anything';
      let home = '';
      let version = '';
      try {
        const pkg = JSON.parse(await fsp.readFile(path.join(ctx.config.root, 'package.json'), 'utf8')) as Record<string, unknown>;
        if (typeof pkg.name === 'string' && pkg.name !== '') name = pkg.name;
        if (typeof pkg.homepage === 'string') home = pkg.homepage;
        const repo = pkg.repository as Record<string, unknown> | undefined;
        if (typeof repo?.url === 'string') home = home || String(repo.url).replace(/^git\+/, '').replace(/\.git$/, '');
        if (typeof pkg.version === 'string') version = pkg.version;
      } catch { /* package.json metadata is optional for feeds */ }
      const entries = parseChangelog(source.text, name);
      if (entries.length === 0) {
        ctx.log.warn(`rss: no "## version — date" sections in ${source.file} — feeds written with zero entries`);
      }
      const outDir = ctx.config.artifactsDir;
      await fsp.mkdir(outDir, { recursive: true });
      await fsp.writeFile(path.join(outDir, 'feed.atom.xml'), atomFeed(name, home, entries), 'utf8');
      await fsp.writeFile(path.join(outDir, 'feed.rss.xml'), rssFeed(name, home, `changelog feed for ${name}${version ? ` (${version})` : ''}`, entries), 'utf8');
      ctx.log.info(`rss: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'} from ${source.file} -> feed.atom.xml + feed.rss.xml`);
      return 0;
    } catch (err) {
      ctx.log.error(`rss: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-rss-changelog',
  name: 'RSS Feed',
  category: 'docs',
  description: 'Publishes the changelog as two static feeds: an Atom and an RSS 2.0 feed in .ta/ with version entries, content-stable sha1 guids, and correctly formatted dates.',
  keywords: ['rss', 'atom', 'feed', 'changelog', 'xml'],
  features: [
    { id: 'docs-rss-changelog:atom', name: 'Atom feed', description: 'feed.atom.xml: feed id, updated stamps (ISO 8601), per-entry summary of the first three bullets, and full item content blocks.', kind: 'generator' },
    { id: 'docs-rss-changelog:rss', name: 'RSS 2.0 feed', description: 'feed.rss.xml: channel metadata (title, link, description, generator) and one item per version section of the changelog.', kind: 'generator' },
    { id: 'docs-rss-changelog:dates', name: 'Date handling', description: 'YYYY-MM-DD (or YYYY-MM) dates parsed from version headings; RSS items get RFC 822 pubDates via a name-table formatter, and unparseable dates fall back to the current time.', kind: 'utility' },
    { id: 'docs-rss-changelog:guid', name: 'Stable guids', description: 'Every entry id is a tag: URI salted with the sha1 of version+items, so readers never see duplicate entries across regenerations (isPermaLink="false").', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(rssCommand);
    } catch {
      ctx.log.warn('docs-rss-changelog: command registration failed — skipping');
    }
  },
};

export default m;
