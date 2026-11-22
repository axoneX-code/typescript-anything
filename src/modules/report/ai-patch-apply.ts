import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { atomicWrite } from '../../util.js';

interface PatchLine { kind: 'ctx' | 'add' | 'del'; text: string }
interface Hunk { oldStart: number; oldCount: number; newStart: number; newCount: number; lines: PatchLine[] }

function stripCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

interface ParsedPatch { hunks: Hunk[]; targetPath: string | null; malformed: string[] }

function parsePatch(patchText: string): ParsedPatch {
  const rawLines = patchText.split('\n').map(stripCr);
  const hunks: Hunk[] = [];
  const malformed: string[] = [];
  let targetPath: string | null = null;
  let current: Hunk | null = null;

  for (const line of rawLines) {
    if (line.startsWith('--- ')) { current = null; continue; }
    if (line.startsWith('+++ ')) {
      targetPath = line.slice(4).split('\t')[0]!.trim().replace(/^[ab]\//, '');
      current = null;
      continue;
    }
    if (line.startsWith('@@')) {
      const m = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      if (!m) {
        malformed.push(`unparsable hunk header: ${line.slice(0, 60)}`);
        current = null;
        continue;
      }
      current = {
        oldStart: Number(m[1]),
        oldCount: m[2] !== undefined ? Number(m[2]) : 1,
        newStart: Number(m[3]),
        newCount: m[4] !== undefined ? Number(m[4]) : 1,
        lines: [],
      };
      hunks.push(current);
      continue;
    }
    if (current === null) continue; // preamble ("diff --git", "index ...")
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    if (line.startsWith(' ')) current.lines.push({ kind: 'ctx', text: line.slice(1) });
    else if (line.startsWith('+')) current.lines.push({ kind: 'add', text: line.slice(1) });
    else if (line.startsWith('-')) current.lines.push({ kind: 'del', text: line.slice(1) });
    else if (line !== '') malformed.push(`hunk line without prefix: ${line.slice(0, 40)}`);
  }

  for (const h of hunks) {
    const old = h.lines.filter((l) => l.kind !== 'add').length;
    const fresh = h.lines.filter((l) => l.kind !== 'del').length;
    if (old !== h.oldCount || fresh !== h.newCount) {
      malformed.push(`hunk @@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@ counts mismatch (${old}/${fresh} actual)`);
    }
  }
  return { hunks, targetPath, malformed };
}

/** Apply hunks with fuzz=0 (exact context match, position drift allowed) on CRLF-tolerant lines. */
function applyHunks(source: string, hunks: Hunk[]): string {
  const usesCrlf = source.includes('\r\n');
  const lines = source.split('\n').map(stripCr);
  let offset = 0;

  hunks.forEach((h, idx) => {
    const expected = h.lines.filter((l) => l.kind !== 'add').map((l) => l.text);
    const startPos = (h.oldCount === 0 ? h.oldStart : h.oldStart - 1) + offset;
    const matchAt = (p: number): boolean =>
      p >= 0 && p + expected.length <= lines.length && expected.every((t, i) => lines[p + i] === t);

    let pos = -1;
    if (matchAt(startPos)) {
      pos = startPos;
    } else {
      for (let d = 1; d <= lines.length; d++) {
        if (matchAt(startPos + d)) { pos = startPos + d; break; }
        if (matchAt(startPos - d)) { pos = startPos - d; break; }
      }
    }
    if (pos === -1) {
      throw new Error(
        `hunk #${idx + 1} (@@ -${h.oldStart},${h.oldCount} +${h.newStart},${h.newCount} @@) does not apply — ` +
          `expected ${expected.length} context/deletion line(s) near line ${h.oldStart}: "${expected[0] ?? '<empty>'}" not found`,
      );
    }
    const replacement: string[] = [];
    let i = 0;
    for (const l of h.lines) {
      if (l.kind === 'ctx') { replacement.push(lines[pos + i]!); i++; }
      else if (l.kind === 'del') i++;
      else replacement.push(l.text);
    }
    lines.splice(pos, expected.length, ...replacement);
    offset += replacement.length - expected.length;
  });

  return lines.join(usesCrlf ? '\r\n' : '\n');
}

const applyPatchCommand: CommandSpec = {
  name: 'apply-patch',
  summary: 'Apply a unified diff (--patch) to a target file: @@ hunk parsing, fuzz=0 exact match, CRLF-tolerant.',
  description:
    'A minimal unified-diff applier for AI-generated patches: parses ---/+++ headers and @@ -l,c +l,c @@ hunks, matches context and deletion lines exactly (fuzz 0, nearest-position drift allowed), applies additions, and rewrites the target preserving its dominant EOL. Any mismatch fails cleanly with the hunk number and the missing context line.',
  usage: 'ta apply-patch --patch <file> [--file <target>]',
  run: async (args, ctx: CliContext) => {
    const patchFlag = typeof args.flags.patch === 'string' && args.flags.patch ? String(args.flags.patch) : null;
    if (!patchFlag) {
      ctx.log.error('--patch <file> is required — pass the unified diff to apply');
      return 2;
    }
    const patchPath = path.resolve(ctx.config.root, patchFlag);
    let patchText: string;
    try {
      patchText = await fsp.readFile(patchPath, 'utf8');
    } catch {
      ctx.log.error(`cannot read patch file '${patchFlag}'`);
      return 2;
    }

    const { hunks, targetPath, malformed } = parsePatch(patchText);
    if (malformed.length) {
      ctx.log.error(`patch is malformed: ${malformed.slice(0, 3).join('; ')}${malformed.length > 3 ? ' …' : ''}`);
      return 1;
    }
    if (!hunks.length) {
      ctx.log.error('patch contains no hunks — nothing to apply');
      return 1;
    }

    const targetFlag = typeof args.flags.file === 'string' && args.flags.file ? String(args.flags.file) : null;
    const targetRel = targetFlag ?? targetPath;
    if (!targetRel) {
      ctx.log.error('no target file: pass --file <target> or include a +++ header in the patch');
      return 2;
    }
    if (targetRel === '/dev/null') {
      ctx.log.error('patch deletes the target — deletion patches are not supported');
      return 1;
    }
    const target = path.resolve(ctx.config.root, targetRel);

    let source: string;
    try {
      source = await fsp.readFile(target, 'utf8');
    } catch {
      ctx.log.error(`cannot read target file '${targetRel}'`);
      return 2;
    }

    let result: string;
    try {
      result = applyHunks(source, hunks);
    } catch (err) {
      ctx.log.error(err instanceof Error ? err.message : String(err));
      return 1;
    }

    await atomicWrite(target, result);
    const delta = result.length - source.length;
    ctx.log.info(
      `applied ${hunks.length} hunk(s) to ${targetRel} (${delta >= 0 ? '+' : ''}${delta} bytes)`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'ai-patch-apply',
  name: 'AI Patch Applier',
  category: 'report',
  description: 'Applies AI-produced unified diffs to project files with strict hunk parsing, fuzz=0 exact context matching, and CRLF tolerance — no external patch binary.',
  keywords: ['patch', 'diff', 'unified-diff', 'ai', 'apply', 'hunks'],
  features: [
    { id: 'ai-patch-apply:hunk-parse', name: 'Hunk parsing', description: 'Parses ---/+++ headers (a/ b/ prefixes and timestamps stripped), @@ -l,c +l,c @@ ranges (count defaults 1), context/plus/minus lines, and "\\ No newline" markers; declared counts are verified against actual lines.', kind: 'utility' },
    { id: 'ai-patch-apply:context-match', name: 'Context match', description: 'Fuzz is exactly 0: every context and deletion line must match the target byte-for-byte; the hunk may drift to the nearest matching position when earlier hunks shifted lines, otherwise the apply fails.', kind: 'utility' },
    { id: 'ai-patch-apply:crlf-tolerant', name: 'CRLF tolerant', description: 'Line comparison strips trailing \\r and the rewritten file keeps the original dominant EOL (LF or CRLF), so patches authored on either ending apply to either file.', kind: 'utility' },
    { id: 'ai-patch-apply:fail-clean', name: 'Fail clean', description: 'Every failure mode (missing patch, malformed hunks, unknown target, context mismatch) returns a nonzero exit with a precise message naming the hunk number and the first missing line — never a partial write.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(applyPatchCommand);
  },
};

export default m;
