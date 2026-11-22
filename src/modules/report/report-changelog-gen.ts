import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, atomicWrite, nowIso } from '../../util.js';

type GateFile = { passed?: boolean; checks?: Array<{ check: string; status: string; severity: string; summary: string }> };
type DiffFile = { total?: number; equal?: number; divergent?: number; errors?: number };

const HEADER = [
  '# CHANGELOG (generated)',
  '',
  '_Emitted by `ta changelog` from .ta/ artifacts. Do not edit by hand — re-running the command refreshes today\'s section._',
  '',
].join('\n');

function sectionTitle(date: string): string {
  return `## ${date} — pipeline run`;
}

function buildSection(gate: GateFile | null, diff: DiffFile | null, modules: number, features: number): string {
  const lines: string[] = [];
  lines.push(sectionTitle(nowIso().slice(0, 10)));
  lines.push('');
  if (gate) {
    const failing = (gate.checks ?? []).filter((c) => c.status === 'fail' || c.status === 'error');
    lines.push(`- gate: ${gate.passed ? 'PASSED' : 'FAILED'} (${gate.checks?.length ?? 0} checks, ${failing.length} failing)`);
  } else {
    lines.push('- gate: no .ta/gate.json artifact for this run');
  }
  if (diff) {
    const total = diff.total ?? 0;
    lines.push(
      `- diff: ${diff.equal ?? 0}/${total} equal, ${diff.divergent ?? 0} divergent, ${diff.errors ?? 0} errored — ` +
        `${(diff.divergent ?? 0) + (diff.errors ?? 0) === 0 ? 'parity proven' : 'parity NOT proven'}`,
    );
  } else {
    lines.push('- diff: no .ta/diff.json artifact for this run');
  }
  lines.push(`- registry: ${modules} modules / ${features} features`);
  lines.push(`- generated: ${nowIso()}`);
  return lines.join('\n');
}

async function readExisting(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

const changelogCommand: CommandSpec = {
  name: 'changelog',
  summary: 'Generate/update CHANGELOG-GENERATED.md with a dated "pipeline run" section from .ta artifacts.',
  description:
    'Reads .ta/gate.json and .ta/diff.json plus live registry counts and writes a bullet-stat section under "## <date> — pipeline run". Re-running on the same date replaces that day\'s section in place (idempotent); sections from other days are preserved and the newest run is kept at the top.',
  usage: 'ta changelog',
  run: async (_args, ctx: CliContext) => {
    const gate = (await readJson(path.join(ctx.config.artifactsDir, 'gate.json'))) as GateFile | null;
    const diff = (await readJson(path.join(ctx.config.artifactsDir, 'diff.json'))) as DiffFile | null;
    const modules = ctx.app.registry.modules.length;
    const features = ctx.app.registry.features.length;

    const section = buildSection(gate, diff, modules, features);
    const file = path.join(ctx.config.root, 'CHANGELOG-GENERATED.md');
    const existing = await readExisting(file);

    let updated = false;
    let body: string;
    if (existing === null) {
      body = HEADER + section + '\n';
    } else {
      const lines = existing.split('\n');
      const title = sectionTitle(nowIso().slice(0, 10));
      const start = lines.findIndex((l) => l === title);
      if (start >= 0) {
        let end = start + 1;
        while (end < lines.length && !lines[end]!.startsWith('## ')) end++;
        lines.splice(start, end - start, ...section.split('\n'));
        updated = true;
      } else {
        let insertAt = lines.findIndex((l) => l.startsWith('## '));
        if (insertAt === -1) insertAt = lines.length;
        lines.splice(insertAt, 0, ...section.split('\n'), '');
      }
      body = lines.join('\n');
      if (!body.endsWith('\n')) body += '\n';
    }

    await atomicWrite(file, body);
    ctx.log.info(
      `CHANGELOG-GENERATED.md ${updated ? 'updated (today\'s section replaced)' : 'written'} — ` +
        `gate ${gate ? (gate.passed ? 'PASSED' : 'FAILED') : 'missing'}, diff ${diff ? `${diff.equal ?? 0}/${diff.total ?? 0} equal` : 'missing'}`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'report-changelog-gen',
  name: 'Changelog Generator',
  category: 'report',
  description: 'Appends a dated, bullet-stat pipeline-run section to CHANGELOG-GENERATED.md from gate/diff artifacts and live registry counts, idempotently per day.',
  keywords: ['changelog', 'release-notes', 'history', 'markdown', 'report'],
  features: [
    { id: 'report-changelog-gen:date-section', name: 'Date section', description: 'Each run lands under a "## <YYYY-MM-DD> — pipeline run" heading; the newest dated section always sits above older ones.', kind: 'generator' },
    { id: 'report-changelog-gen:stat-bullets', name: 'Stat bullets', description: 'The section body is a bullet list: gate verdict with check counts, diff equal/divergent/error counts with a parity verdict, registry module/feature counts, and the generation timestamp.', kind: 'generator' },
    { id: 'report-changelog-gen:idempotent-update', name: 'Idempotent update', description: 'Re-running ta changelog on the same date replaces that day\'s section in place instead of duplicating it; other dates are preserved untouched.', kind: 'command' },
    { id: 'report-changelog-gen:generated-md', name: 'Generated markdown', description: 'Writes CHANGELOG-GENERATED.md at the project root with a fixed "generated, do not edit" preamble on first creation.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(changelogCommand);
  },
};

export default m;
