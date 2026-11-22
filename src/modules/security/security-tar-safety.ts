import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * security-tar-safety — path-traversal guards for tar-like member names.
 * Lexical normalization handles `./`, `//`, `.` and `..` segments plus
 * backslash separators and drive letters; escape detection reports where a
 * hostile name would land, and the guard refuses with a reason. A gate
 * check proves the guard on a hostile+benign vector.
 */

/** Windows reserved device names that must never become files. */
const DEVICE_NAMES = new Set(['CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'LPT1', 'LPT2', 'LPT3']);

/** Lexically normalize a member name (posix-ish; backslashes count as separators). */
export function normalizeMemberName(raw: string): string {
  const unified = raw.replaceAll('\\', '/');
  const parts: string[] = [];
  for (const seg of unified.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0 || parts[parts.length - 1] === '..') parts.push('..');
      else parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

export interface TarVerdict { safe: boolean; normalized: string; reason: string | null }

/** Decide whether a member name may be extracted under a root directory. */
export function guardMember(raw: string): TarVerdict {
  const trimmed = raw.replace(/[\u0000-\u001f]/g, '');
  if (trimmed !== raw) return { safe: false, normalized: '', reason: 'control characters in member name' };
  if (/^[a-zA-Z]:/.test(trimmed)) return { safe: false, normalized: '', reason: 'windows drive-letter path' };
  if (trimmed.startsWith('/') || trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return { safe: false, normalized: '', reason: 'absolute path' };
  if (trimmed.startsWith('%2e%2e') || /%2e%2e/i.test(trimmed)) return { safe: false, normalized: '', reason: 'percent-encoded dot-dot segment' };
  const normalized = normalizeMemberName(trimmed);
  if (normalized === '' ) return { safe: false, normalized: '', reason: 'member name normalizes to the root itself' };
  if (normalized === '..' || normalized.startsWith('../')) return { safe: false, normalized, reason: `escapes the root by ${normalized.split('/').length - 1} segment(s)` };
  if (normalized.split('/').some((seg) => DEVICE_NAMES.has(seg.toUpperCase()))) {
    const dev = normalized.split('/').find((seg) => DEVICE_NAMES.has(seg.toUpperCase()))!;
    return { safe: false, normalized, reason: `windows reserved device name '${dev}'` };
  }
  if (/(?:^|\/)\.{2,}(?:$|\/)/.test(normalized)) return { safe: false, normalized, reason: 'residual dot-dot segment after normalization' };
  return { safe: true, normalized, reason: null };
}

const HOSTILE: readonly string[] = [
  '../evil.txt', '/etc/passwd', 'a/../../b', '..', './../x', 'a\\..\\..\\b', 'C:\\Users\\x', 'c:/win',
  '//server/share', '....//....//win', '%2e%2e/win', 'CON', 'a/NUL/b', 'a/../.././b',
];
const BENIGN: readonly string[] = [
  'src/index.ts', './a/b/c.ts', 'a//b/c', 'a/./b', 'folder/', 'a/../b', 'pkg/lib/x.d.ts',
];

const tarSafetyCheck: GateCheck = {
  id: 'security-tar-safety:guard',
  name: 'Tar member traversal guard',
  severity: 'error',
  description: 'Proves the tar-name guard: every hostile member name is refused with a reason, every benign name normalizes to a root-relative path.',
  run: (): CheckResult => {
    const id = 'security-tar-safety:guard';
    const problems: string[] = [];
    const report: string[] = [];
    for (const name of HOSTILE) {
      const v = guardMember(name);
      if (!v.safe) report.push(`refused '${name}' — ${v.reason}`);
      else problems.push(`hostile name '${name}' was accepted (normalized '${v.normalized}')`);
    }
    for (const name of BENIGN) {
      const v = guardMember(name);
      if (v.safe) report.push(`allowed '${name}' -> '${v.normalized}'`);
      else problems.push(`benign name '${name}' was refused (${v.reason})`);
    }
    if (problems.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `tar guard regression: ${problems.length} misjudged member name(s)`, details: [...problems.slice(0, 10)] };
    }
    return { check: id, status: 'pass', severity: 'error', summary: `tar guard: ${HOSTILE.length} hostile member names refused, ${BENIGN.length} benign names normalized safely`, details: report.slice(0, 12) };
  },
};

const m: Module = {
  id: 'security-tar-safety',
  name: 'Tar Safety',
  category: 'security',
  description: 'Guards tar-like member names against path traversal: names are lexically normalized (separators, dots, drive letters, control chars, encoded dots), escapes detected and refused with a reason, proven by a gate check.',
  keywords: ['tar', 'path-traversal', 'extraction', 'normalize', 'security'],
  features: [
    { id: 'security-tar-safety:normalize', name: 'Normalize', description: 'normalizeMemberName unifies backslash separators, collapses //, . and .. segments, and keeps leading dot-dots visible for detection.', kind: 'utility' },
    { id: 'security-tar-safety:escape-detect', name: 'Escape detect', description: 'guardMember flags absolute paths, drive letters, UNC shares, control characters, percent-encoded dot-dots and windows device names with a concrete reason.', kind: 'detector' },
    { id: 'security-tar-safety:refuse', name: 'Refuse', description: 'Unsafe members are refused with their reason and never produce a target path — the verdict carries no extracted location to misuse.', kind: 'policy' },
    { id: 'security-tar-safety:report', name: 'Report', description: 'The gate check runs a hostile+benign vector and prints per-name refuse/allow lines; any misjudgment fails the check.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(tarSafetyCheck); } catch (err) { ctx.log.warn(`security-tar-safety: registration failed: ${String(err)}`); }
  },
};

export default m;
