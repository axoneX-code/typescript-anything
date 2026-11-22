import * as fsSync from 'node:fs';
import path from 'node:path';
import type { CheckResult, CommandSpec, CliContext, GateCheck, GateContext, Module } from '../../types.js';

/**
 * security-eval-quarantine — dynamic code execution sites (direct eval
 * calls, Function constructors) are quarantined instead of hard-failing
 * the gate: severity warn, every site listed with file:line, and a
 * quarantine note that routes review to `ta eval-list`, which prints each
 * site with a two-line code context. Regexes are written so this module
 * never flags itself.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function lineOf(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

/** First-party sources: dist, declarations, and known-bad fixture trees are out of scope. */
function isSource(rel: string): boolean {
  if (!/\.(?:ts|js|mjs|cjs)$/.test(rel)) return false;
  if (rel.endsWith('.d.ts') || rel.startsWith('dist/')) return false;
  if (rel.startsWith('src/modules/fuzz/')) return false;
  if (rel.startsWith('test/') || rel.startsWith('tests/')) return false;
  if (rel.startsWith('examples/') || rel.includes('/fixtures/')) return false;
  return true;
}

function gateFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) => isSource(rel));
  } catch {
    return [];
  }
}

const EVAL_SITE = /\beval\s*\(/g;            // eval-sites
const FN_CTOR = /\bnew\s+Function\s*\(/g;    // function-ctor

const QUARANTINE_NOTE = 'quarantined: gate still passes, but dynamic code must run behind a vetted allowlist/sandbox — review with `ta eval-list` before release';

interface Site {
  file: string;
  line: number;
  kind: string;
  context: string; // the site line plus the following line (context-print), truncated for safe display
}

function scanText(file: string, text: string): Site[] {
  const lines = text.split('\n');
  const sites: Site[] = [];
  for (const { re, kind } of [
    { re: EVAL_SITE, kind: 'eval invocation (eval-sites)' },
    { re: FN_CTOR, kind: 'Function constructor (function-ctor)' },
  ] as const) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const line = lineOf(text, m.index);
      const here = (lines[line - 1] ?? '').trim();
      const next = (lines[line] ?? '').trim();
      sites.push({ file, line, kind, context: `${here} / ${next}`.slice(0, 200) });
    }
  }
  return sites;
}

/** CLI-side walker: the command context has no listFiles, so walk the project root directly. */
function walkSources(root: string): string[] {
  const out: string[] = [];
  const skip = new Set(['node_modules', '.git', '.ta', 'dist', '.cache', 'coverage']);
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop() as string;
    let entries;
    try { entries = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (skip.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else {
        const rel = path.relative(root, full).replaceAll('\\', '/');
        if (isSource(rel)) out.push(rel);
      }
    }
  }
  return out.sort();
}

const evalListCommand: CommandSpec = {
  name: 'eval-list',
  summary: 'List every dynamic code execution site (eval calls, Function constructors) with a two-line code context.',
  usage: 'ta eval-list',
  description: 'Scans first-party sources and prints file:line plus the site line and the following line, so quarantine review never needs a grep.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const rels = walkSources(ctx.config.root);
    const sites: Site[] = [];
    for (const rel of rels) {
      let text: string;
      try { text = fsSync.readFileSync(path.resolve(ctx.config.root, rel), 'utf8'); } catch { continue; }
      sites.push(...scanText(rel, text));
    }
    if (sites.length === 0) {
      ctx.log.info(`eval-list: no dynamic code sites across ${rels.length} files — quarantine is empty`);
      return 0;
    }
    ctx.log.table(sites.map((s) => ({ file: s.file, line: s.line, kind: s.kind, context: s.context })));
    for (const s of sites) ctx.log.warn(`eval-list: ${s.file}:${s.line} ${s.kind} — ${QUARANTINE_NOTE}`);
    return 0;
  },
};

const m: Module = {
  id: 'security-eval-quarantine',
  name: 'Eval Quarantine',
  category: 'security',
  description: 'Quarantines dynamic code execution sites (eval calls, Function constructors) as gate warnings with file:line details, and lists them with two-line context via ta eval-list.',
  keywords: ['eval', 'dynamic-code', 'quarantine', 'security', 'function-constructor'],
  features: [
    { id: 'security-eval-quarantine:eval-sites', name: 'Eval sites', description: 'Detects direct eval call sites in first-party sources with file:line precision.', kind: 'detector' },
    { id: 'security-eval-quarantine:function-ctor', name: 'Function ctor', description: 'Detects Function-constructor usage — equivalent code-injection power to eval.', kind: 'detector' },
    { id: 'security-eval-quarantine:context-print', name: 'Context print', description: 'ta eval-list prints each site with the site line plus the following line, capped to a safe display width.', kind: 'command' },
    { id: 'security-eval-quarantine:quarantine-note', name: 'Quarantine note', description: 'Warn-severity sites carry an explicit quarantine note routing review to ta eval-list instead of hard-failing the gate.', kind: 'policy' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'security-eval-quarantine:dynamic-code',
      name: 'Dynamic code quarantine',
      severity: 'warn',
      description: 'Reports dynamic code execution sites as warnings with quarantine guidance.',
      run(gctx: GateContext): CheckResult {
        const id = 'security-eval-quarantine:dynamic-code';
        try {
          const files = gateFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no first-party sources to scan', []);
          const sites: Site[] = [];
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            sites.push(...scanText(f, text));
          }
          if (sites.length > 0) {
            const details = sites.slice(0, 10).map((s) => `${s.file}:${s.line} ${s.kind} — ${QUARANTINE_NOTE}`);
            return res(id, 'warn', 'warn', `${sites.length} dynamic code sites across ${files.length} files — ${QUARANTINE_NOTE}`, details);
          }
          return res(id, 'pass', 'warn', `no dynamic code sites across ${files.length} files — quarantine empty`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
    ctx.registerCommand(evalListCommand);
  },
};

export default m;
