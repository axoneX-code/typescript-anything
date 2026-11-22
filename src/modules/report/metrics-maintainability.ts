import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { walkFiles, writeJson, nowIso } from '../../util.js';

const BRANCH_TOKENS: Array<{ re: RegExp; weight: number }> = [
  { re: /\bif\s*\(/g, weight: 1 },
  { re: /\bfor(?:\s+await)?\s*\(/g, weight: 1 },
  { re: /\bwhile\s*\(/g, weight: 1 },
  { re: /\bcase\b/g, weight: 1 },
  { re: /\bcatch\b/g, weight: 2 },
  { re: /&&/g, weight: 1 },
  { re: /\|\|/g, weight: 1 },
  { re: /\?(?![?.=])/g, weight: 1 },
];

function stripCommentsStrings(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

function branchCount(clean: string): number {
  let n = 0;
  for (const t of BRANCH_TOKENS) n += (clean.match(t.re) ?? []).length * t.weight;
  return n;
}

function maxNesting(clean: string): number {
  let depth = 0;
  let max = 0;
  for (const ch of clean) {
    if (ch === '{') { depth++; if (depth > max) max = depth; }
    else if (ch === '}') depth = Math.max(0, depth - 1);
  }
  return max;
}

/** Count comment lines (// line comments, /* blocks, jsdoc bodies) vs code lines. */
function lineStats(src: string): { commentLines: number; codeLines: number; total: number } {
  const lines = src.split('\n');
  let commentLines = 0;
  let codeLines = 0;
  let inBlock = false;
  for (const raw of lines) {
    const l = raw.trim();
    if (inBlock) {
      commentLines++;
      if (l.endsWith('*/')) inBlock = false;
      continue;
    }
    if (l.startsWith('/*')) { commentLines++; if (!l.endsWith('*/')) inBlock = true; continue; }
    if (l.startsWith('//') || l.startsWith('*')) { commentLines++; continue; }
    if (!l) continue;
    codeLines++;
  }
  return { commentLines, codeLines, total: lines.length };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

interface MaintainRow {
  file: string;
  score: number;
  branches: number;
  codeLines: number;
  commentLines: number;
  commentDensity: number;
  nesting: number;
}

const maintainCommand: CommandSpec = {
  name: 'maintain',
  summary: 'Composite maintainability index (0-100) per .ts file — branch density vs comment coverage; worst first.',
  description:
    'Scores each TypeScript file: 100 minus a branch-density penalty (branches per code line x 600, capped 55), minus a deep-nesting penalty (only above depth 3, capped 20), plus a comment-density bonus (up to +20). Results are written to .ta/maintainability.json sorted ascending (worst first) and the worst 15 are printed.',
  usage: 'ta maintain',
  run: async (_args, ctx: CliContext) => {
    const root = ctx.config.entry;
    const files = (await walkFiles(root)).filter((f) => f.ext === 'ts');
    const rows: MaintainRow[] = [];
    for (const f of files) {
      const src = f.text ?? '';
      const clean = stripCommentsStrings(src);
      const branches = branchCount(clean);
      const nesting = maxNesting(clean);
      const ls = lineStats(src);
      const branchDensity = branches / Math.max(1, ls.codeLines);
      const commentDensity = ls.commentLines / Math.max(1, ls.codeLines);
      const densityPenalty = Math.min(55, Math.round(branchDensity * 600));
      const nestingPenalty = Math.min(20, Math.max(0, nesting - 3) * 4);
      const commentBonus = Math.min(20, Math.round(commentDensity * 20));
      const score = clamp(100 - densityPenalty - nestingPenalty + commentBonus, 1, 100);
      rows.push({
        file: f.path,
        score,
        branches,
        codeLines: ls.codeLines,
        commentLines: ls.commentLines,
        commentDensity: Number(commentDensity.toFixed(3)),
        nesting,
      });
    }
    rows.sort((a, b) => a.score - b.score || a.file.localeCompare(b.file));

    const out = path.join(ctx.config.artifactsDir, 'maintainability.json');
    if (!rows.length) {
      await writeJson(out, { generatedAt: nowIso(), root, summary: { files: 0 }, files: [] });
      ctx.log.warn(`no .ts sources found under ${root} — nothing to score`);
      return 0;
    }
    const mid = Math.floor(rows.length / 2);
    const median = rows.length % 2 ? rows[mid]!.score : Math.round((rows[mid - 1]!.score + rows[mid]!.score) / 2);
    const summary = {
      files: rows.length,
      median,
      mean: Math.round(rows.reduce((a, r) => a + r.score, 0) / rows.length),
      worst: rows[0]!.file,
      best: rows[rows.length - 1]!.file,
      scoredBelow60: rows.filter((r) => r.score < 60).length,
    };
    await writeJson(out, { generatedAt: nowIso(), root, summary, files: rows });
    ctx.log.table(rows.slice(0, 15).map((r) => ({
      file: r.file,
      score: r.score,
      branches: r.branches,
      comment: `${(r.commentDensity * 100).toFixed(0)}%`,
      nesting: r.nesting,
    })));
    ctx.log.info(`.ta/maintainability.json written — worst first: ${summary.worst} (score ${rows[0]!.score}), median ${median}, ${summary.scoredBelow60} file(s) below 60`);
    return 0;
  },
};

const m: Module = {
  id: 'metrics-maintainability',
  name: 'Maintainability Index',
  category: 'report',
  description: 'Composite 0-100 maintainability score per TypeScript file blending branch density, nesting depth, and comment coverage; worst files surface first.',
  keywords: ['maintainability', 'index', 'metrics', 'comment-density', 'technical-debt'],
  features: [
    { id: 'metrics-maintainability:composite-score', name: 'Composite score', description: 'Each file gets a 0-100 score: 100 minus branch-density penalty (capped 55) minus nesting penalty above depth 3 (capped 20) plus a comment bonus (capped +20), clamped to [1,100].', kind: 'analyzer' },
    { id: 'metrics-maintainability:comment-density', name: 'Comment density', description: 'Counts // line comments, block comments, and jsdoc continuation lines against code lines; density feeds the bonus and is stored per-file at 3-decimal precision.', kind: 'analyzer' },
    { id: 'metrics-maintainability:worst-first', name: 'Worst first', description: 'The JSON artifact and the console table are sorted ascending by score, so the least maintainable files lead the list with their branches/nesting/comment columns.', kind: 'command' },
    { id: 'metrics-maintainability:json-write', name: 'JSON write', description: 'Writes .ta/maintainability.json with generatedAt, root, aggregate summary (median, mean, worst/best file, count below 60), and every per-file row.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(maintainCommand);
  },
};

export default m;
