import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * ai-case-miner — AST-lite mining of additional recorded cases from existing
 * test files. Known unit names come from .ta/cases.jsonl; every literal-only
 * call site in *.test.* / *.spec.* files is extracted, sanitized (length
 * caps, literal-only args), deduped by a unit+args signature, and hard-capped
 * by the mining budget before being reported as findings.
 */

const TEST_RE = /\.(test|spec)\.[cm]?[jt]s$/;
const MAX_ARGS = 8;
const MAX_STR = 120;
const BUDGET = 40;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function knownUnits(artifactsDir: string): Promise<Set<string>> {
  const units = new Set<string>();
  let text = '';
  try {
    text = await fsp.readFile(path.join(artifactsDir, 'cases.jsonl'), 'utf8');
  } catch {
    return units;
  }
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    try {
      const row: unknown = JSON.parse(t);
      if (isPlainObject(row) && typeof row['unit'] === 'string') units.add(row['unit']);
    } catch {
      // malformed rows cannot contribute unit names
    }
  }
  return units;
}

/** Split an argument list on top-level commas only (bracket-aware). */
function splitArgs(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    if (ch === ')' || ch === ']' || ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim() !== '') parts.push(cur);
  return parts;
}

const LITERAL_RE = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|true|false|null|undefined)$/;

/** A literal token is kept only when it is JSON-ish, short, and clean. */
function sanitized(token: string): string | null {
  const t = token.trim();
  if (t === '') return null;
  if (t.length > MAX_STR) return null;
  if (t.startsWith('[') || t.startsWith('{')) {
    // bracketed literals must themselves parse as JSON
    try {
      JSON.parse(t.replace(/'/g, '"'));
    } catch {
      return null;
    }
    return t;
  }
  if (!LITERAL_RE.test(t)) return null;
  if (t.length > 0 && /[\u0000-\u0008\u000e-\u001f]/.test(t)) return null;
  return t;
}

interface Mined { unit: string; args: string[]; file: string; line: number }

/** Extract sanitized, deduped literal call sites for one unit name in text. */
function mineUnit(unit: string, file: string, text: string, seen: Set<string>): Mined[] {
  const out: Mined[] = [];
  const callRe = new RegExp(`(?<![\\w$.])${unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\(`, 'g');
  let match: RegExpExecArray | null;
  while ((match = callRe.exec(text)) !== null) {
    const open = match.index + match[0].length;
    // AST-lite: only flat calls (no nested parens) are mined — nested ones
    // need a real parser and are left to `ta record`.
    let close = open;
    while (close < text.length && text[close] !== ')' && text[close] !== '\n') close++;
    if (close >= text.length || text[close] === '\n') continue;
    const line = text.slice(0, match.index).split('\n').length;
    const rawArgs = splitArgs(text.slice(open, close)).slice(0, MAX_ARGS);
    const args: string[] = [];
    for (const raw of rawArgs) {
      const keep = sanitized(raw);
      if (keep === null) {
        args.length = 0;
        break;
      }
      args.push(keep);
    }
    if (args.length === 0 && rawArgs.length > 0) continue; // non-literal call — not minable
    if (args.length === 0) continue;
    const sig = `${unit}|${args.join(',')}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    out.push({ unit, args, file, line });
  }
  return out;
}

const caseMiner: Analyzer = {
  id: 'ai-case-miner',
  name: 'Case Miner',
  description: 'Mines literal-only call sites of recorded units from test files as candidate additional cases (sanitized, deduped, budget-capped).',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const units = await knownUnits(path.join(ctx.projectRoot, (ctx.config as { artifactsDir?: string }).artifactsDir ?? '.ta'));
    if (units.size === 0) {
      findings.push({
        analyzer: 'ai-case-miner',
        file: '.ta/cases.jsonl',
        message: 'no recorded units — run `ta record` before mining test files for extra cases',
        severity: 'info',
      });
      return findings;
    }
    const seen = new Set<string>();
    const mined: Mined[] = [];
    let skipped = 0;
    for (const f of ctx.files) {
      if (!TEST_RE.test(f.path) || typeof f.text !== 'string') continue;
      for (const unit of units) {
        for (const hit of mineUnit(unit, f.path, f.text, seen)) {
          if (mined.length >= BUDGET) {
            skipped++;
            continue;
          }
          mined.push(hit);
        }
      }
    }
    for (const hit of mined.slice(0, 12)) {
      findings.push({
        analyzer: 'ai-case-miner',
        file: hit.file,
        line: hit.line,
        message: `mined case candidate: ${hit.unit}(${hit.args.join(', ')}) — literal-only, deduped`,
        severity: 'info',
      });
    }
    findings.push({
      analyzer: 'ai-case-miner',
      file: '.ta/cases.jsonl',
      message: `mined ${mined.length} candidate case(s) across ${units.size} unit(s) (budget cap ${BUDGET}, ${skipped} beyond cap skipped; dedupe on unit+args)`,
      severity: mined.length === 0 ? 'info' : 'warn',
    });
    return findings;
  },
};

const m: Module = {
  id: 'ai-case-miner',
  name: 'Case Miner',
  category: 'ai',
  description:
    'Mines additional recorded-case candidates from existing test files: literal-only call sites of known units, sanitized, deduped, and budget-capped before reporting.',
  keywords: ['mine', 'cases', 'tests', 'evidence', 'dedupe'],
  features: [
    { id: 'ai-case-miner:extract-calls', name: 'Extract calls', description: 'AST-lite scanner finds flat call sites of every unit recorded in cases.jsonl inside *.test.* / *.spec.* files and reports file+line for each.', kind: 'analyzer' },
    { id: 'ai-case-miner:sanitize', name: 'Sanitize', description: 'Only JSON-ish literal arguments survive mining: capped length, control-character-free strings, numbers, booleans, null, and parseable bracketed literals.', kind: 'analyzer' },
    { id: 'ai-case-miner:dedupe', name: 'Dedupe', description: 'Every candidate is keyed by unit+canonical-args signature so the same call site in two test files yields one candidate.', kind: 'utility' },
    { id: 'ai-case-miner:budget-cap', name: 'Budget cap', description: 'Mining is hard-capped at 40 candidates per analyze run; the summary finding reports how many were skipped beyond the cap.', kind: 'policy' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(caseMiner);
    } catch (err) {
      ctx.log.warn(`ai-case-miner: analyzer registration failed: ${String(err)}`);
    }
  },
};

export default m;
