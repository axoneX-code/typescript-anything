import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-adr-store — `ta adr` is a tiny architecture-decision-record store in
 * docs/adr/: `new` scaffolds numbered ADRs from a template, `list` renders an
 * index table, `status` walks a validated lifecycle chain, and `supersede`
 * marks one ADR as replaced by a later one.
 */

interface AdrMeta {
  num: number;
  file: string;
  title: string;
  status: string;
  date: string;
}

const STATUS_LINE = /^- Status:\s*(.+)$/m;
const DATE_LINE = /^- Date:\s*(.+)$/m;

/** Validated lifecycle: proposed -> accepted/rejected; accepted -> deprecated/superseded. */
const TRANSITIONS: Record<string, readonly string[]> = {
  proposed: ['accepted', 'rejected'],
  accepted: ['deprecated', 'superseded'],
  deprecated: ['superseded'],
  rejected: [],
  superseded: [],
};
const DISPLAY: Record<string, string> = {
  proposed: 'Proposed', accepted: 'Accepted', rejected: 'Rejected', deprecated: 'Deprecated', superseded: 'Superseded',
};

function display(s: string): string {
  return DISPLAY[s.toLowerCase()] ?? s;
}

function adrDir(root: string): string {
  return path.join(root, 'docs', 'adr');
}

async function readAdrs(root: string): Promise<AdrMeta[]> {
  const out: AdrMeta[] = [];
  let names: string[] = [];
  try {
    names = await fsp.readdir(adrDir(root));
  } catch {
    return out;
  }
  for (const name of names) {
    const num = /^ADR-(\d+)[-.]/.exec(name);
    if (!num || !name.endsWith('.md')) continue;
    let title = name;
    let status = 'Proposed';
    let date = '';
    try {
      const text = await fsp.readFile(path.join(adrDir(root), name), 'utf8');
      const h1 = /^#\s+(.+)$/m.exec(text)?.[1] ?? '';
      title = h1.replace(/^ADR-\d+:\s*/, '') || name;
      status = STATUS_LINE.exec(text)?.[1] ?? 'Proposed';
      date = DATE_LINE.exec(text)?.[1] ?? '';
    } catch { /* unreadable files still list with defaults */ }
    out.push({ num: Number(num[1]), file: name, title, status, date });
  }
  return out.sort((a, b) => a.num - b.num);
}

function template(num: number, title: string): string {
  const id = `ADR-${String(num).padStart(4, '0')}`;
  return [
    `# ${id}: ${title}`,
    '',
    `- Status: Proposed`,
    `- Date: ${new Date().toISOString().slice(0, 10)}`,
    '- Supersedes: — (none)',
    '',
    '## Context',
    '',
    '_What forces are in play — the project state, constraints, and prior decisions this builds on._',
    '',
    '## Decision',
    '',
    '_The change we are making, stated in one confident sentence._',
    '',
    '## Consequences',
    '',
    '_What becomes easier, what becomes harder, and how we will notice if this was wrong._',
    '',
  ].join('\n');
}

async function loadOne(root: string, n: number): Promise<{ meta: AdrMeta | null; text: string | null }> {
  const adrs = await readAdrs(root);
  const meta = adrs.find((a) => a.num === n) ?? null;
  if (meta === null) return { meta: null, text: null };
  const text = await fsp.readFile(path.join(adrDir(root), meta.file), 'utf8');
  return { meta, text };
}

async function writeStatus(root: string, meta: AdrMeta, text: string, newStatusLine: string): Promise<void> {
  await fsp.writeFile(path.join(adrDir(root), meta.file), text.replace(STATUS_LINE, `- Status: ${newStatusLine}`) + (text.endsWith('\n') ? '' : '\n'), 'utf8');
}

const adrCommand: CommandSpec = {
  name: 'adr',
  summary: 'Architecture decision records in docs/adr/: new <title>, list, status <n> <status>, supersede <n> <by>.',
  description:
    'A tiny ADR store: `ta adr new "Title"` scaffolds the next numbered record (metadata lines plus Context/Decision/Consequences), `ta adr list` renders the index table, `ta adr status <n> <status>` only allows lifecycle transitions from the validated chain (proposed -> accepted/rejected, accepted -> deprecated/superseded), and `ta adr supersede <n> <m>` flips record n to "Superseded by ADR-m" after checking that m exists.',
  usage: 'ta adr <new "title" | list | status <n> <status> | supersede <n> <by>>',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const [verb, a, b] = args.positionals;
      const root = ctx.config.root;
      const adrs = await readAdrs(root);
      if (verb === undefined || verb === 'list') {
        ctx.log.table(adrs.map((x) => ({ adr: `ADR-${String(x.num).padStart(4, '0')}`, title: x.title, status: x.status, date: x.date })));
        ctx.log.info(`adr: ${adrs.length} record(s) in ${path.relative(root, adrDir(root))}`);
        return 0;
      }
      if (verb === 'new') {
        const title = a ?? '';
        if (title === '') { ctx.log.error('adr new: a title is required — ta adr new "Use evidence markers"'); return 2; }
        const next = adrs.length > 0 ? adrs[adrs.length - 1]!.num + 1 : 1;
        const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'decision';
        const file = `ADR-${String(next).padStart(4, '0')}-${slug}.md`;
        await fsp.mkdir(adrDir(root), { recursive: true });
        await fsp.writeFile(path.join(adrDir(root), file), template(next, title), 'utf8');
        ctx.log.info(`adr: wrote ${path.join(path.relative(root, adrDir(root)), file)} — status Proposed`);
        return 0;
      }
      if (verb === 'status' || verb === 'supersede') {
        const n = Number(a);
        if (!Number.isInteger(n) || n <= 0) { ctx.log.error(`adr ${verb}: expected a record number, got '${a ?? ''}'`); return 2; }
        const { meta, text } = await loadOne(root, n);
        if (meta === null || text === null) { ctx.log.error(`adr: ADR-${n} not found in docs/adr/`); return 2; }
        const current = (STATUS_LINE.exec(text)?.[1] ?? 'Proposed').split(' ')[0]!.toLowerCase();
        if (verb === 'status') {
          const next = (b ?? '').toLowerCase();
          const allowed = TRANSITIONS[current] ?? [];
          if (!(next in DISPLAY)) { ctx.log.error(`adr status: unknown status '${b ?? ''}' — use proposed|accepted|rejected|deprecated|superseded`); return 2; }
          if (!allowed.includes(next)) { ctx.log.error(`adr status: ${display(current)} -> ${display(next)} is not a valid transition (allowed: ${allowed.map(display).join(', ') || 'none'})`); return 2; }
          await writeStatus(root, meta, text, display(next));
          ctx.log.info(`adr: ADR-${n} ${display(current)} -> ${display(next)}`);
          return 0;
        }
        const by = Number(b);
        if (!Number.isInteger(by) || by <= 0) { ctx.log.error('adr supersede: expected `supersede <n> <by>` with two record numbers'); return 2; }
        if (!(await readAdrs(root)).some((x) => x.num === by)) { ctx.log.error(`adr supersede: ADR-${by} does not exist yet — create it first`); return 2; }
        if (current !== 'accepted' && current !== 'deprecated') { ctx.log.error(`adr supersede: ADR-${n} is ${display(current)} — only accepted or deprecated records can be superseded`); return 2; }
        await writeStatus(root, meta, text, `Superseded by ADR-${String(by).padStart(4, '0')}`);
        ctx.log.info(`adr: ADR-${n} superseded by ADR-${String(by).padStart(4, '0')} (status was ${display(current)})`);
        return 0;
      }
      ctx.log.error(`adr: unknown verb '${verb}' — use new | list | status | supersede`);
      return 2;
    } catch (err) {
      ctx.log.error(`adr: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-adr-store',
  name: 'ADR Store',
  category: 'docs',
  description: 'A tiny architecture-decision-record store in docs/adr/: numbered templates, an index listing, supersede links between records, and a validated status lifecycle chain.',
  keywords: ['adr', 'decisions', 'architecture', 'records'],
  features: [
    { id: 'docs-adr-store:template', name: 'ADR template', description: 'ta adr new "Title" picks the next free number, slugifies the title into the filename, and scaffolds metadata lines plus Context/Decision/Consequences sections.', kind: 'command' },
    { id: 'docs-adr-store:index', name: 'Index table', description: 'ta adr list parses every docs/adr/ADR-*.md (h1 title, Status, Date) and renders a sorted index table plus a count line.', kind: 'command' },
    { id: 'docs-adr-store:supersede', name: 'Supersede links', description: 'ta adr supersede <n> <m> verifies record m exists and that n is accepted or deprecated, then rewrites n\'s Status line to "Superseded by ADR-m".', kind: 'command' },
    { id: 'docs-adr-store:status', name: 'Status chain', description: 'ta adr status validates lifecycle transitions (proposed -> accepted/rejected, accepted -> deprecated/superseded, deprecated -> superseded) and rejects anything else with the allowed list.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(adrCommand);
    } catch {
      ctx.log.warn('docs-adr-store: command registration failed — skipping');
    }
  },
};

export default m;
