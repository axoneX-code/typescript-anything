import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * record-fd-snapshot — analyzes the open fd table against the recorded
 * evidence: every fd from /proc/self/fd is classified by kind (file,
 * directory, socket, pipe, anon_inode, device, deleted), its open flags are
 * parsed from /proc/self/fdinfo, and leak suspects (deleted targets, high fd
 * counts, fds-per-case growth) are reported as findings. The full table is
 * flushed to .ta/fd-snapshot.json.
 */
const MAX_EMITTED_FDS = 256;
const FD_COUNT_WARN = 64;
const FD_PER_CASE_WARN = 8;

interface FdEntry {
  fd: number; target: string; kind: string;
  flagsOctal: string | null; mode: string | null; append: boolean | null; pos: number | null;
}

function classifyKind(target: string): string {
  if (target === '') return 'unknown';
  if (/^socket:\[/.test(target)) return 'socket';
  if (/^pipe:\[/.test(target)) return 'pipe';
  if (/^anon_inode:/.test(target)) return 'anon_inode';
  if (/\(deleted\)$/.test(target)) return 'deleted';
  if (/^\/dev\//.test(target)) return 'device';
  return 'path';
}

function parseFlags(text: string): { flagsOctal: string | null; mode: string | null; append: boolean | null; pos: number | null } {
  const flagsMatch = /^flags:\s*(\d+)$/m.exec(text);
  const posMatch = /^pos:\s*(\d+)$/m.exec(text);
  const pos = posMatch === null ? null : Number(posMatch[1]);
  if (flagsMatch === null) return { flagsOctal: null, mode: null, append: null, pos };
  const flags = parseInt(flagsMatch[1], 8);
  const access = flags & 0o3;
  return {
    flagsOctal: `0o${flagsMatch[1]}`,
    mode: access === 0o1 ? 'write' : access === 0o2 ? 'read-write' : 'read',
    append: (flags & 0o2000) !== 0,
    pos,
  };
}

async function snapshotFds(): Promise<{ available: boolean; entries: FdEntry[]; error?: string }> {
  try {
    const names = await fsp.readdir('/proc/self/fd');
    const entries: FdEntry[] = [];
    for (const name of names) {
      const fd = Number(name);
      if (!Number.isInteger(fd) || fd < 0) continue;
      let target = '';
      try {
        target = await fsp.readlink(`/proc/self/fd/${fd}`);
      } catch {
        target = '';
      }
      let kind = classifyKind(target);
      if (kind === 'path') {
        try {
          kind = (await fsp.stat(target)).isDirectory() ? 'directory' : 'file';
        } catch {
          kind = 'file';
        }
      }
      let flags: ReturnType<typeof parseFlags> = { flagsOctal: null, mode: null, append: null, pos: null };
      try {
        flags = parseFlags(await fsp.readFile(`/proc/self/fdinfo/${fd}`, 'utf8'));
      } catch {
        // fdinfo is best effort — entries without it still classify
      }
      entries.push({ fd, target, kind, ...flags });
    }
    return { available: true, entries };
  } catch (err) {
    return { available: false, entries: [], error: String(err) };
  }
}

async function countCases(casesFile: string): Promise<number> {
  try {
    const text = await fsp.readFile(casesFile, 'utf8');
    return text.split('\n').filter((line) => line.trim() !== '').length;
  } catch {
    return 0;
  }
}

const analyzer: Analyzer = {
  id: 'record-fd-snapshot',
  name: 'FD Snapshot',
  description: 'Snapshots the open fd table (/proc/self/fd with fdinfo flags), classifies every fd by kind, and flags leak suspects against the recorded case count.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    try {
      const snap = await snapshotFds();
      const caseCount = await countCases(path.join(ctx.config.artifactsDir, 'cases.jsonl'));
      const file = path.join(ctx.config.artifactsDir, 'fd-snapshot.json');
      await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
      if (!snap.available) {
        findings.push({ analyzer: 'record-fd-snapshot', file: '.ta/fd-snapshot.json', message: `fd table unavailable on this platform (${snap.error ?? 'no /proc/self/fd'}) — snapshot skipped`, severity: 'info' });
        await fsp.writeFile(file, JSON.stringify({ generatedAt: new Date().toISOString(), available: false, caseCount }, null, 2) + '\n', 'utf8');
        return findings;
      }
      const kinds: Record<string, number> = {};
      const modes: Record<string, number> = {};
      const deleted: FdEntry[] = [];
      for (const entry of snap.entries) {
        kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
        if (entry.mode !== null) modes[entry.mode] = (modes[entry.mode] ?? 0) + 1;
        if (entry.kind === 'deleted') deleted.push(entry);
      }
      const fdsPerCase = caseCount > 0 ? Number((snap.entries.length / caseCount).toFixed(2)) : snap.entries.length;
      const suspects: Array<{ fd: number; target: string; kind: string; reason: string }> = deleted.slice(0, 8).map((e) => ({ fd: e.fd, target: e.target, kind: 'deleted', reason: 'targets an unlinked path but the descriptor is still open' }));
      if (snap.entries.length > FD_COUNT_WARN) {
        suspects.push({ fd: -1, target: '', kind: 'count', reason: `${snap.entries.length} open fds exceed the ${FD_COUNT_WARN} fd baseline` });
      }
      if (caseCount > 0 && fdsPerCase > FD_PER_CASE_WARN) {
        suspects.push({ fd: -1, target: '', kind: 'ratio', reason: `fds-per-case ${fdsPerCase} (caseCount ${caseCount}) suggests descriptors accumulating per recorded case` });
      }
      const artifact = {
        generatedAt: new Date().toISOString(), pid: process.pid, available: true,
        fdCount: snap.entries.length, caseCount, fdsPerCase, kinds, modes, leakSuspects: suspects,
        fds: snap.entries.slice(0, MAX_EMITTED_FDS), truncated: snap.entries.length > MAX_EMITTED_FDS,
        note: 'fd table of the analyzing process; flags parsed from /proc/self/fdinfo (octal + derived access mode)',
      };
      await fsp.writeFile(file, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
      findings.push({
        analyzer: 'record-fd-snapshot', file: '.ta/fd-snapshot.json', severity: 'info',
        message: `fd snapshot: ${snap.entries.length} open fds (${Object.entries(kinds).map(([k, v]) => `${v} ${k}`).join(', ')}) — fds-per-case ${fdsPerCase} over ${caseCount} recorded cases -> ${path.basename(file)}`,
      });
      for (const suspect of suspects.slice(0, 8)) {
        findings.push({
          analyzer: 'record-fd-snapshot', severity: 'warn',
          file: suspect.fd >= 0 ? `/proc/self/fd/${suspect.fd}` : '.ta/fd-snapshot.json',
          message: suspect.fd >= 0 ? `fd ${suspect.fd} (${suspect.kind}) targets ${suspect.target} — leak suspect: ${suspect.reason}` : `leak suspect: ${suspect.reason}`,
        });
      }
    } catch (err) {
      findings.push({ analyzer: 'record-fd-snapshot', file: '.ta/fd-snapshot.json', message: `fd snapshot failed: ${String(err)}`, severity: 'warn' });
    }
    return findings;
  },
};

const m: Module = {
  id: 'record-fd-snapshot',
  name: 'FD Snapshot',
  category: 'record',
  description: 'Snapshots the open fd table per analyze run — kinds from /proc/self/fd targets, flags from /proc/self/fdinfo — and flags deleted-target and fds-per-case leak suspects against the recorded evidence.',
  keywords: ['fd', 'file-descriptor', 'leak', 'proc', 'snapshot'],
  features: [
    { id: 'record-fd-snapshot:fd-table', name: 'FD table', description: 'Reads /proc/self/fd and resolves every descriptor target via readlink, emitting the table (capped at 256 entries) to .ta/fd-snapshot.json.', kind: 'analyzer' },
    { id: 'record-fd-snapshot:fd-kinds', name: 'FD kinds', description: 'Classifies each fd as file, directory, socket, pipe, anon_inode, device, deleted or unknown and reports the kind histogram.', kind: 'analyzer' },
    { id: 'record-fd-snapshot:fd-flags', name: 'FD flags', description: 'Parses /proc/self/fdinfo flags (octal) into derived access mode (read/write/read-write) and append flag, plus the file position.', kind: 'analyzer' },
    { id: 'record-fd-snapshot:leak-suspect', name: 'Leak suspects', description: 'Flags fds targeting unlinked paths, fd counts over a 64 baseline, and fds-per-case ratios over 8 against cases.jsonl, as warn findings.', kind: 'detector' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch (err) {
      ctx.log.warn(`record-fd-snapshot: analyzer registration failed: ${String(err)}`);
    }
  },
};

export default m;
