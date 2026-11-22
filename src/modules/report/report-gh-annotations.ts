import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * report-gh-annotations — renders gate/diff findings as GitHub Actions
 * workflow commands: status+severity (or diff verdict) map to
 * error/warning/notice levels, file:line locations are mined from check
 * detail lines, messages are %-escaped per the workflow-command format,
 * output is capped at the documented 10-annotation threshold with an
 * overflow line, and the commands are written to
 * .ta/gh-annotations.txt for piping in CI.
 */

const ANNOTATION_CAP = 10;
const FILE_LINE_RE = /([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+):(\d+)/;

type Level = 'error' | 'warning' | 'notice';

interface Annotation { level: Level; file: string | null; line: number | null; message: string }

function levelForGate(status: string, severity: string): Level | null {
  if (status === 'pass') return null;
  if (status === 'skip' || status === 'warn') return 'notice';
  return severity === 'error' ? 'error' : 'warning';
}

function levelForDiff(status: string): Level | null {
  if (status === 'equal') return null;
  if (status === 'timeout') return 'warning';
  return 'error';
}

function fromGate(artifacts: ReportContext['artifacts']): Annotation[] {
  const out: Annotation[] = [];
  for (const c of artifacts.gate?.checks ?? []) {
    const level = levelForGate(c.status, c.severity);
    if (level === null) continue;
    const text = [c.summary, ...c.details].join(' — ');
    const located = FILE_LINE_RE.exec(text);
    out.push({ level, file: located?.[1] ?? null, line: located?.[2] ? Number(located[2]) : null, message: text.slice(0, 240) });
  }
  return out;
}

function fromDiff(artifacts: ReportContext['artifacts']): Annotation[] {
  const out: Annotation[] = [];
  for (const c of artifacts.diff?.cases ?? []) {
    const level = levelForDiff(c.status);
    if (level === null) continue;
    const text = `Case ${c.id} (unit '${c.unit}') ${c.status} at ${c.path ?? '$'}${c.reason ? ` — ${c.reason}` : ''}`;
    out.push({ level, file: null, line: null, message: text.slice(0, 240) });
  }
  return out;
}

/** Workflow-command escaping: % -> %25, CR -> %0D, LF -> %0A (properties additionally escape ':'). */
function escapeMessage(message: string): string {
  return message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

function escapeProperty(value: string): string {
  return escapeMessage(value).replaceAll(':', '%3A');
}

function formatAnnotation(a: Annotation): string {
  const props: string[] = [];
  if (a.file !== null) props.push(`file=${escapeProperty(a.file)}`);
  if (a.line !== null) props.push(`line=${a.line}`);
  const head = `::${a.level}${props.length > 0 ? ` ${props.join(',')}` : ''}::`;
  return `${head}${escapeMessage(a.message)}`;
}

function buildAnnotations(rctx: ReportContext): { annotations: Annotation[]; omitted: number } {
  const all = [...fromGate(rctx.artifacts), ...fromDiff(rctx.artifacts)];
  const capped = all.slice(0, ANNOTATION_CAP);
  return { annotations: capped, omitted: all.length - capped.length };
}

const ghSection: ReporterSection = {
  id: 'report-gh-annotations',
  title: 'GitHub Actions annotations',
  order: 670,
  description: 'Gate and diff findings as GitHub workflow commands: level mapping, file:line mining, %-escaping, and a 10-annotation cap with an overflow note.',
  render: async (rctx: ReportContext): Promise<string> => {
    const { annotations, omitted } = buildAnnotations(rctx);
    const commands = annotations.map(formatAnnotation);
    if (omitted > 0) commands.push(`::notice::${escapeMessage(`${omitted} more finding(s) exist beyond the ${ANNOTATION_CAP}-annotation GitHub display cap — see gate.json/diff.json`)}`);
    let wrote = false;
    const outPath = path.join(rctx.config.artifactsDir, 'gh-annotations.txt');
    if (commands.length > 0) {
      try {
        await fsp.mkdir(rctx.config.artifactsDir, { recursive: true });
        await fsp.writeFile(outPath, commands.join('\n') + '\n', 'utf8');
        wrote = true;
      } catch { /* best-effort emit; inline rendering still happens */ }
    }
    const lines: string[] = ['### GitHub Actions annotations', ''];
    if (commands.length === 0) {
      lines.push('- no failing/warning/skipped checks and no divergent cases — nothing to annotate');
      lines.push('');
      return lines.join('\n');
    }
    const counts = { error: 0, warning: 0, notice: 0 };
    for (const a of annotations) counts[a.level]++;
    lines.push(`- levels: ${counts.error} error, ${counts.warning} warning, ${counts.notice} notice (cap ${ANNOTATION_CAP}${omitted > 0 ? `, ${omitted} omitted beyond cap` : ''})`);
    lines.push(wrote ? `- emit file: \`${outPath}\` — pipe it in CI (\`cat ${outPath}\`) to surface annotations on the run` : '- emit file: not written (artifacts dir unwritable — commands inline only)');
    lines.push('');
    lines.push('```text');
    lines.push(...commands);
    lines.push('```');
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'report-gh-annotations',
  name: 'GH Annotations',
  category: 'report',
  description: 'Renders gate and diff findings as GitHub Actions workflow commands: status/severity to level mapping, file:line mining from details, %-escaped messages, a 10-annotation threshold with overflow notice, and a .ta/gh-annotations.txt emit file for CI piping.',
  keywords: ['github', 'actions', 'annotations', 'workflow-commands', 'report'],
  features: [
    { id: 'report-gh-annotations:mapping', name: 'Level mapping', description: 'Gate fail+error → error, fail+warn → warning, warn/skip → notice; diff divergent/error → error and timeout → warning; pass/equal emit nothing.', kind: 'report' },
    { id: 'report-gh-annotations:file-line-mining', name: 'File:line mining', description: 'The first file.ts:123 pair found in a check summary/details becomes the annotation\'s file= and line= properties, so gated findings deep-link to source.', kind: 'report' },
    { id: 'report-gh-annotations:threshold-cap', name: 'Threshold cap', description: 'At most 10 annotations render (GitHub\'s documented display cap); the remainder becomes a single notice reporting how many were omitted.', kind: 'policy' },
    { id: 'report-gh-annotations:emit-format', name: 'Emit + format', description: 'Messages are %-escaped (percent, CR, LF, plus the colon inside properties) per the workflow-command spec, and the command list is written to .ta/gh-annotations.txt for cat-piping in CI.', kind: 'report' },
  ],
  register(ctx) {
    try { ctx.registerReporter(ghSection); } catch (err) { ctx.log.warn(`report-gh-annotations: registration failed: ${String(err)}`); }
  },
};

export { formatAnnotation, buildAnnotations };
export default m;
