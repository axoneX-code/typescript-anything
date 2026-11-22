import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * port-arity-check — enforces arity parity between the original JS sources
 * and their TS ports: functions are collected with a paren-depth param
 * scanner (named declarations and named arrows), arities are compared per
 * matching file stem and function name, rest-vs-fixed mismatches are flagged,
 * `arguments` object usage is detected (arrows do not bind it), and a
 * side-by-side table is logged for `ta analyze`.
 */
const JS_EXTS = new Set(['js', 'mjs', 'cjs']);
const TS_EXTS = new Set(['ts', 'mts', 'cts', 'tsx']);

interface FnInfo { name: string; line: number; arity: number; rest: boolean; usesArguments: boolean }
interface FileFns { file: string; stem: string; ts: boolean; fns: Map<string, FnInfo> }

const FN_RE = /(?:^|\n)[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g;
const ARROW_RE = /(?:^|\n)[ \t]*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?\(/g;

const lineOf = (text: string, idx: number): number => text.slice(0, idx).split('\n').length;

/** Index of the ')' matching the '(' at openIdx; -1 when unbalanced within bounds. */
function closeParen(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < Math.min(text.length, openIdx + 2000); i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Top-level comma split of a parameter list (depth-aware, default values included). */
function splitParams(params: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of params) {
    if (ch === '(' || ch === '[' || ch === '{') { depth++; cur += ch; }
    else if (ch === ')' || ch === ']' || ch === '}') { depth--; cur += ch; }
    else if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter((p) => p.length > 0);
}

/** Function body after the param close: block bodies brace-balanced, expression bodies bounded. */
function bodyOf(text: string, closeIdx: number): string {
  let i = closeIdx + 1;
  while (i < text.length && /\s/.test(text[i] ?? '')) i++;
  if (text.startsWith('=>', i)) i += 2;
  while (i < text.length && /\s/.test(text[i] ?? '')) i++;
  if ((text[i] ?? '') !== '{') return text.slice(i, i + 400);
  const start = i;
  let depth = 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return text.slice(start);
}

function collect(text: string, re: RegExp): FnInfo[] {
  const out: FnInfo[] = [];
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const name = m[1] ?? '';
    if (!name) continue;
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = closeParen(text, openIdx);
    if (closeIdx < 0) continue;
    const parts = splitParams(text.slice(openIdx + 1, closeIdx));
    const body = bodyOf(text, closeIdx);
    out.push({
      name,
      line: lineOf(text, m.index),
      arity: parts.length,
      rest: (parts[0] ?? '').startsWith('...'),
      usesArguments: /\barguments\b/.test(body),
    });
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

function scanFile(text: string): Map<string, FnInfo> {
  const map = new Map<string, FnInfo>();
  for (const fn of [...collect(text, FN_RE), ...collect(text, ARROW_RE)]) map.set(fn.name, fn);
  return map;
}

const arityAnalyzer: Analyzer = {
  id: 'port-arity-check',
  name: 'Arity parity analyzer',
  description: 'Enforces arity parity between original JS functions and their TS port twins (matched by file stem and function name), flagging mismatches, rest-vs-fixed divergence, and arguments-object usage.',
  analyze: async (ctx: AnalyzeContext): Promise<Finding[]> => {
    const findings: Finding[] = [];
    const scanned: FileFns[] = [];
    for (const f of ctx.files) {
      const ts = TS_EXTS.has(f.ext) || f.isTypescript;
      if (!ts && !JS_EXTS.has(f.ext)) continue;
      if (f.path.endsWith('.d.ts')) continue;
      let text = f.text ?? null;
      if (text === null) {
        try { text = await fsp.readFile(path.join(ctx.projectRoot, f.path), 'utf8'); } catch { continue; }
      }
      if (!text) continue;
      const fns = scanFile(text);
      const stem = path.basename(f.path).replace(/\.[^.]+$/, '');
      scanned.push({ file: f.path, stem, ts, fns });
      // arguments-object usage: the port must stay a function expression or adopt a rest parameter
      for (const fn of fns.values()) {
        if (fn.usesArguments) {
          findings.push({
            analyzer: 'port-arity-check',
            file: f.path,
            line: fn.line,
            message: `function '${fn.name}' uses the arguments object — the port must keep a function declaration (arrows do not bind arguments) or convert to a rest parameter`,
            severity: 'info',
          });
        }
      }
    }
    const originals = scanned.filter((s) => !s.ts);
    const ports = scanned.filter((s) => s.ts);
    const tableRows: Array<Record<string, unknown>> = [];
    for (const orig of originals) {
      const port = ports.find((p) => p.stem === orig.stem);
      if (!port) continue;
      for (const [name, ofn] of orig.fns) {
        const pfn = port.fns.get(name);
        if (!pfn) continue;
        const arityOk = ofn.arity === pfn.arity;
        const restOk = ofn.rest === pfn.rest;
        if (!arityOk) {
          findings.push({
            analyzer: 'port-arity-check',
            file: port.file,
            line: pfn.line,
            message: `arity parity: '${name}' declares ${ofn.arity} param(s) in ${orig.file} but ${pfn.arity} in the port — extra arguments are dropped or the call throws`,
            severity: 'error',
          });
        }
        if (!restOk) {
          findings.push({
            analyzer: 'port-arity-check',
            file: port.file,
            line: pfn.line,
            message: `rest-vs-n: '${name}' is ${ofn.rest ? 'rest (...args)' : 'fixed-arity'} in the original but ${pfn.rest ? 'rest (...args)' : 'fixed-arity'} in the port — variadic call sites diverge`,
            severity: 'warn',
          });
        }
        tableRows.push({
          pair: `${orig.file} -> ${port.file}`,
          fn: name,
          original: ofn.rest ? `...(${ofn.arity})` : String(ofn.arity),
          ported: pfn.rest ? `...(${pfn.arity})` : String(pfn.arity),
          verdict: arityOk && restOk ? 'match' : 'mismatch',
        });
      }
    }
    if (tableRows.length) {
      ctx.log.table(tableRows.slice(0, 30));
      ctx.log.info(`port-arity-check: ${tableRows.length} function pair(s) compared across ${originals.length} original(s); ${tableRows.filter((r) => r.verdict === 'mismatch').length} mismatch(es)`);
    } else {
      ctx.log.info('port-arity-check: no original/port stem pairs with shared function names found — nothing to compare');
    }
    return findings;
  },
};

const m: Module = {
  id: 'port-arity-check',
  name: 'Arity Check',
  category: 'port',
  description: 'Enforces arity parity between the original and the port: per-function param counts matched by file stem, rest-vs-fixed divergence, and arguments-object usage, reported as findings plus a logged comparison table.',
  keywords: ['arity', 'parameters', 'rest', 'arguments', 'parity', 'port'],
  features: [
    { id: 'port-arity-check:arity', name: 'Arity parity', description: 'Named functions and arrows are collected with a paren-depth param scanner; same-stem, same-name pairs with differing param counts produce an error finding on the port.', kind: 'analyzer' },
    { id: 'port-arity-check:rest-vs-n', name: 'Rest vs fixed', description: 'A rest parameter (...args) on one side against a fixed arity on the other is flagged as a warn finding — variadic call sites diverge silently otherwise.', kind: 'detector' },
    { id: 'port-arity-check:arguments', name: 'Arguments usage', description: 'Bodies containing the arguments object produce an info finding: the port must keep a function declaration (arrows do not bind arguments) or switch to a rest parameter.', kind: 'detector' },
    { id: 'port-arity-check:report', name: 'Parity report', description: 'A side-by-side table (pair, fn, original arity, ported arity, verdict) is logged via the analyze logger, capped at 30 rows, plus the pair/mismatch totals.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(arityAnalyzer);
  },
};

export default m;
