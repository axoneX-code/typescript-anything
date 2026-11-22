import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { walkFiles, writeJson, nowIso } from '../../util.js';

/** Weighted branch tokens for approximated cyclomatic complexity. */
const BRANCH_TOKENS: Array<{ re: RegExp; token: string; weight: number }> = [
  { re: /\bif\s*\(/g, token: 'if', weight: 1 },
  { re: /\bfor(?:\s+await)?\s*\(/g, token: 'for', weight: 1 },
  { re: /\bwhile\s*\(/g, token: 'while', weight: 1 },
  { re: /\bcase\b/g, token: 'case', weight: 1 },
  { re: /\bcatch\b/g, token: 'catch', weight: 2 },
  { re: /&&/g, token: '&&', weight: 1 },
  { re: /\|\|/g, token: '||', weight: 1 },
  { re: /\?(?![?.=])/g, token: '?:', weight: 1 },
];

function stripNoise(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""')
    .replace(/`(?:[^`\\]|\\.)*`/g, '``');
}

function branchScore(clean: string): number {
  let score = 0;
  for (const t of BRANCH_TOKENS) {
    const n = (clean.match(t.re) ?? []).length;
    score += n * t.weight;
  }
  return score;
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

interface FileComplexity { file: string; complexity: number; branches: number; nesting: number; lines: number }

const complexityCommand: CommandSpec = {
  name: 'complexity',
  summary: 'Compute approximated cyclomatic complexity + nesting depth per .ts file; top-15 table and .ta/complexity.json.',
  description:
    'Scans every .ts file under the entry directory, strips comments and string literals, then counts weighted branch tokens (if/for/while/case=1, catch=2, &&, ||, ternary ?) plus max brace nesting. Writes .ta/complexity.json and prints the top-15 most complex files.',
  usage: 'ta complexity',
  run: async (_args, ctx: CliContext) => {
    const root = ctx.config.entry;
    const files = (await walkFiles(root)).filter((f) => f.ext === 'ts');
    const rows: FileComplexity[] = [];
    for (const f of files) {
      const clean = stripNoise(f.text ?? '');
      const branches = branchScore(clean);
      rows.push({
        file: f.path,
        complexity: 1 + branches,
        branches,
        nesting: maxNesting(clean),
        lines: f.lines,
      });
    }
    rows.sort((a, b) => b.complexity - a.complexity || a.file.localeCompare(b.file));
    const top = rows.slice(0, 15);
    const summary = {
      files: rows.length,
      totalBranches: rows.reduce((a, r) => a + r.branches, 0),
      avgComplexity: rows.length ? Number((rows.reduce((a, r) => a + r.complexity, 0) / rows.length).toFixed(2)) : 0,
      maxComplexity: rows.length ? rows[0]!.complexity : 0,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'complexity.json'), {
      generatedAt: nowIso(),
      root,
      summary,
      top,
      files: rows,
    });

    if (!rows.length) {
      ctx.log.warn(`no .ts sources found under ${root} — nothing to score`);
      return 0;
    }
    ctx.log.table(top.map((r) => ({ file: r.file, complexity: r.complexity, branches: r.branches, nesting: r.nesting, lines: r.lines })));
    ctx.log.info(`.ta/complexity.json written — ${summary.files} files, avg complexity ${summary.avgComplexity}, max ${summary.maxComplexity}`);
    return 0;
  },
};

const m: Module = {
  id: 'metrics-complexity',
  name: 'Complexity Metrics',
  category: 'report',
  description: 'Approximated cyclomatic complexity per TypeScript file from weighted branch keywords and brace nesting, with a top-15 table and a JSON artifact.',
  keywords: ['complexity', 'cyclomatic', 'metrics', 'nesting', 'refactor'],
  features: [
    { id: 'metrics-complexity:branch-count', name: 'Branch count', description: 'Counts if/for-await/while/case/catch, &&, ||, and ternary ? occurrences in comment- and string-stripped source to approximate decision points per file.', kind: 'analyzer' },
    { id: 'metrics-complexity:keyword-weights', name: 'Keyword weights', description: 'Branch tokens carry weights (control-flow keywords 1, catch 2 because exceptional paths compound) and complexity = 1 + weighted branch score.', kind: 'analyzer' },
    { id: 'metrics-complexity:nesting-depth', name: 'Nesting depth', description: 'Max brace depth is tracked per file and shown alongside complexity so deep-but-flat and shallow-but-branchy files are distinguishable.', kind: 'analyzer' },
    { id: 'metrics-complexity:top15-table', name: 'Top-15 table', description: 'The 15 most complex files are printed as an aligned console table and stored under `top` in .ta/complexity.json for trend tracking.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(complexityCommand);
  },
};

export default m;
