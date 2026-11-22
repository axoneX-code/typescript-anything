import path from 'node:path';
import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * security-zip-slip — archive extraction safety policy. Entry names are
 * validated (absolute paths, dot-dot escapes, drive letters, backslash
 * tricks, percent-encoded dots, trailing dot/space), targets are computed
 * with an explicit post-join containment re-check, and every decision lands
 * in an audit line. A gate check proves the policy on a hostile+benign set.
 */

export interface EntryDecision { entry: string; allowed: boolean; target: string | null; reason: string | null }

function lexicallyClean(name: string): string {
  const parts: string[] = [];
  for (const seg of name.replaceAll('\\', '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return ''; // escapes immediately
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

/** Validate a single archive entry name. */
export function entryVerdict(name: string): EntryDecision {
  if (/[\u0000-\u001f]/.test(name)) return { entry: name, allowed: false, target: null, reason: 'control characters in entry name' };
  if (/^[a-zA-Z]:/.test(name)) return { entry: name, allowed: false, target: null, reason: 'drive-letter entry' };
  if (name.startsWith('/') || name.startsWith('//')) return { entry: name, allowed: false, target: null, reason: 'absolute entry' };
  if (/%2e/i.test(name) && /\.\./i.test(decodeURIComponentSafe(name))) return { entry: name, allowed: false, target: null, reason: 'percent-encoded dot segments' };
  if (/[. ]$/.test(name)) return { entry: name, allowed: false, target: null, reason: 'trailing dot/space (windows path confusion)' };
  const clean = lexicallyClean(name);
  if (clean === '') return { entry: name, allowed: false, target: null, reason: 'entry escapes the root during normalization' };
  return { entry: name, allowed: true, target: clean, reason: null };
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Plan an extraction: every allowed entry gets a verified in-root target; refusals carry reasons. */
export function planExtraction(entries: readonly string[], root: string): { decisions: EntryDecision[]; audit: string[] } {
  const decisions: EntryDecision[] = [];
  const audit: string[] = [];
  for (const entry of entries) {
    const verdict = entryVerdict(entry);
    if (!verdict.allowed) {
      audit.push(`REFUSE '${entry}' — ${verdict.reason}`);
      decisions.push(verdict);
      continue;
    }
    const target = path.resolve(root, verdict.target ?? '');
    const rel = path.relative(path.resolve(root), target);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      const refused: EntryDecision = { entry, allowed: false, target: null, reason: 'computed target escapes the root (post-join verify)' };
      audit.push(`REFUSE '${entry}' — ${refused.reason}`);
      decisions.push(refused);
      continue;
    }
    audit.push(`ALLOW '${entry}' -> ${rel.replaceAll('\\', '/')}`);
    decisions.push({ entry, allowed: true, target: rel.replaceAll('\\', '/'), reason: null });
  }
  return { decisions, audit };
}

const HOSTILE_ENTRIES: readonly string[] = [
  '../outside.txt', '/root.txt', 'c:\\windows\\evil', 'a/../../b/c.txt', '..\\up.txt',
  '%2e%2e/encoded.txt', 'trailing.', 'trailing ', 'a/b\x00c.txt',
];
const BENIGN_ENTRIES: readonly string[] = [
  'index.js', 'lib/util.js', 'dist/app/bundle.js', 'a/./b.ts', 'a//double.ts', 'pkg/data.json',
];

const zipSlipCheck: GateCheck = {
  id: 'security-zip-slip:policy',
  name: 'Zip-slip extraction policy',
  severity: 'error',
  description: 'Proves the extraction policy: hostile entries are refused with reasons, benign entries plan in-root targets verified after the join.',
  run: (): CheckResult => {
    const id = 'security-zip-slip:policy';
    const root = path.resolve('/tmp/ta-zip-slip-root');
    const { decisions, audit } = planExtraction([...HOSTILE_ENTRIES, ...BENIGN_ENTRIES], root);
    const problems: string[] = [];
    let refused = 0;
    let allowed = 0;
    decisions.forEach((d, i) => {
      const isHostile = i < HOSTILE_ENTRIES.length;
      if (d.allowed) {
        allowed++;
        if (isHostile) problems.push(`hostile entry '${d.entry}' was allowed to ${d.target}`);
        else if (d.target === null || d.target.startsWith('..') || path.isAbsolute(d.target)) problems.push(`benign entry '${d.entry}' planned an out-of-root target ${d.target}`);
      } else {
        refused++;
        if (!isHostile) problems.push(`benign entry '${d.entry}' was refused (${d.reason})`);
        else if (d.reason === null) problems.push(`hostile entry '${d.entry}' refused without a reason`);
      }
    });
    if (problems.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `zip-slip policy regression: ${problems.length} misplanned entr(y|ies)`, details: problems.slice(0, 10) };
    }
    return {
      check: id,
      status: 'pass',
      severity: 'error',
      summary: `zip-slip policy: ${refused} hostile entries refused, ${allowed} benign entries verified in-root`,
      details: audit.slice(0, 12),
    };
  },
};

const m: Module = {
  id: 'security-zip-slip',
  name: 'Zip Slip',
  category: 'security',
  description: 'Guards archive extraction against zip-slip: entry names are policy-checked (absolute paths, dot-dot, drive letters, encoded dots, trailing dots/spaces), targets are re-verified after joining the root, and every decision lands in the audit trail.',
  keywords: ['zip', 'archive', 'extraction', 'zip-slip', 'traversal', 'security'],
  features: [
    { id: 'security-zip-slip:entry-names', name: 'Entry names', description: 'entryVerdict validates one archive entry name: control chars, drive letters, absolute paths, percent-encoded dot segments and windows trailing dot/space tricks are refused.', kind: 'detector' },
    { id: 'security-zip-slip:escape-refuse', name: 'Escape refuse', description: 'Lexical normalization rejects dot-dot segments that would escape the root, and a post-join containment re-check (path.relative) refuses any target that still lands outside.', kind: 'policy' },
    { id: 'security-zip-slip:audit-trail', name: 'Audit trail', description: 'planExtraction returns one ALLOW/REFUSE audit line per entry so extraction decisions are reviewable after the fact.', kind: 'utility' },
    { id: 'security-zip-slip:policy-proof', name: 'Policy proof', description: 'A gate check runs 9 hostile + 6 benign entries through the planner and fails if any hostile entry gets a target or any benign entry is refused.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(zipSlipCheck); } catch (err) { ctx.log.warn(`security-zip-slip: registration failed: ${String(err)}`); }
  },
};

export default m;
