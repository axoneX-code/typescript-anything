import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * ai-review-bot — a rule-based review of ported TypeScript, rendered as a
 * `ta report` section. Rules scan every file listed in .ta/port-manifest.json
 * (any casts, ts-ignore/ts-nocheck, unfinished-work markers, untyped
 * exports); verdicts start at approve and are merged (warn→comment,
 * fail→request-changes) together with the replay diff artifact before
 * formatting as review comments (`file:line: [ta-review/<rule>] message`).
 */

interface Comment { path: string; line: number; rule: string; message: string; level: 'warn' | 'error' }
type Verdict = 'approve' | 'comment' | 'request-changes';

const MAX_COMMENTS = 40;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try { const d: unknown = JSON.parse(await fsp.readFile(file, 'utf8')); return isPlainObject(d) ? d : null; } catch { return null; }
}

/** Ported file list from the port manifest (rel paths). */
async function portedFiles(root: string, artifactsDir: string): Promise<string[]> {
  const manifest = await readJson(path.join(artifactsDir, 'port-manifest.json'));
  const rows = manifest !== null && Array.isArray(manifest['files']) ? manifest['files'] : [];
  const out: string[] = [];
  for (const r of rows) {
    if (isPlainObject(r) && typeof r['out'] === 'string') out.push(r['out']);
  }
  return out;
}

interface Rule { rule: string; level: 'warn' | 'error'; re: RegExp; message: string }

const RULES: Rule[] = [
  { rule: 'any-cast', level: 'warn', re: /:\s*any\b|as\s+any\b|<any>/, message: 'an `any` erases evidence-backed types — replace with a recorded or inferred type' },
  { rule: 'ts-ignore', level: 'warn', re: /@ts-ignore/, message: '@ts-ignore hides a real type divergence instead of fixing it' },
  { rule: 'ts-nocheck', level: 'error', re: /@ts-nocheck/, message: '@ts-nocheck disables checking for the whole file — never acceptable in a port' },
  { rule: 'unfinished-marker', level: 'warn', re: /\b(?:\u0054ODO|\u0046IXME|\u0048ACK|XXX)\b/, message: 'unfinished-work markers mean the port is not done — finish it or gate it behind a checkpoint' },
  { rule: 'untyped-export', level: 'warn', re: /^export\s+(async\s+)?function\s+\w+\s*\([^)]*\)\s*\{/m, message: 'exported function without an explicit return type — replay evidence can infer one' },
];

/** Run every rule over one ported file's text, capped per file. */
function reviewText(rel: string, text: string): Comment[] {
  const lines = text.split('\n');
  const comments: Comment[] = [];
  for (const rule of RULES) {
    for (let i = 0; i < lines.length && comments.length < MAX_COMMENTS; i++) {
      const line = lines[i] ?? '';
      if (rule.rule === 'untyped-export' && rule.re.test(line) && !/:\s*[A-Za-z_{[]/.test(line.replace(/\{[\s\S]*$/, ''))) {
        comments.push({ path: rel, line: i + 1, rule: rule.rule, message: rule.message, level: rule.level });
      } else if (rule.rule !== 'untyped-export' && rule.re.test(line)) {
        comments.push({ path: rel, line: i + 1, rule: rule.rule, message: rule.message, level: rule.level });
      }
    }
  }
  return comments;
}

/** Verdict merge: any error → request-changes; any warn (or diff divergent) → comment. */
function mergeVerdict(comments: Comment[], divergent: number): Verdict {
  if (comments.some((c) => c.level === 'error') || divergent > 0) return 'request-changes';
  if (comments.length > 0) return 'comment';
  return 'approve';
}

function formatComment(c: Comment): string {
  return `${c.path}:${c.line}: [ta-review/${c.rule}] ${c.message}`;
}

const reviewSection: ReporterSection = {
  id: 'ai-review-bot:section',
  title: 'AI Review Bot',
  order: 6100,
  description: 'Rule-based review of the ported files with a merged verdict (diff divergences included) and `path:line: [rule]` comments.',
  render: async (ctx: ReportContext): Promise<string> => {
    const files = await portedFiles(ctx.projectRoot, ctx.config.artifactsDir);
    if (files.length === 0) {
      return '## AI review bot\n\n_No port manifest found — run `ta port` so the review bot has ported files to review._';
    }
    const comments: Comment[] = [];
    let unreadable = 0;
    for (const rel of files) {
      let text: string;
      try {
        text = await fsp.readFile(path.join(ctx.projectRoot, rel), 'utf8');
      } catch {
        unreadable++;
        continue;
      }
      comments.push(...reviewText(rel, text));
    }
    const divergent = ctx.artifacts.diff?.divergent ?? 0;
    const verdict = mergeVerdict(comments.slice(0, MAX_COMMENTS), divergent);
    const lines = [
      `## AI review bot — verdict: **${verdict}**`,
      `- reviewed files: ${files.length}${unreadable > 0 ? ` (${unreadable} unreadable)` : ''}`,
      `- comments: ${comments.length} (cap ${MAX_COMMENTS}) · any-casts: ${comments.filter((c) => c.rule === 'any-cast').length} · ts-suppressions: ${comments.filter((c) => c.rule === 'ts-ignore' || c.rule === 'ts-nocheck').length} · unfinished markers: ${comments.filter((c) => c.rule === 'unfinished-marker').length}`,
      `- replay divergences folded into the verdict: ${divergent}`,
      '',
      '```text',
      ...comments.slice(0, MAX_COMMENTS).map(formatComment),
      comments.length > 0 ? '' : '(no rule hits — the port looks clean under the current rule set)',
      '```',
    ];
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'ai-review-bot',
  name: 'Review Bot',
  category: 'ai',
  description:
    'Reviews ported TypeScript with a fixed rule set (any casts, ts-suppressions, unfinished-work markers, untyped exports), merges the verdict with replay divergences, and renders `path:line: [rule]` review comments in `ta report`.',
  keywords: ['review', 'verdict', 'critique', 'diff', 'port'],
  features: [
    { id: 'ai-review-bot:rule-set', name: 'Rule set', description: 'Five line-based rules scan every ported file from the port manifest: any-cast, ts-ignore, ts-nocheck, unfinished-marker, and untyped-export.', kind: 'policy' },
    { id: 'ai-review-bot:verdict-merge', name: 'Verdict merge', description: 'Per-file comments merge into one verdict — any error comment or any replay divergence forces request-changes; warnings cap it at comment; otherwise approve.', kind: 'utility' },
    { id: 'ai-review-bot:comment-format', name: 'Comment format', description: 'Every hit is formatted as `file:line: [ta-review/<rule>] message` — the same shape a human reviewer or agent would leave.', kind: 'report' },
    { id: 'ai-review-bot:diff-verdict', name: 'Diff verdict', description: 'The replay diff artifact is folded into the review: divergent replay cases downgrade the verdict no matter how clean the source looks.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(reviewSection);
    } catch (err) {
      ctx.log.warn(`ai-review-bot: reporter registration failed: ${String(err)}`);
    }
  },
};

export default m;
