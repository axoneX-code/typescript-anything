import type { Module, PortTransform } from '../../types.js';

/**
 * swap-marker-restore — byte-exact restore of marked edit blocks. The
 * transform parses typescript-anything marker blocks in the source and
 * strips every swap-family block (ids starting with 'swap-', or an
 * explicit id list from config), preserving every byte outside the
 * removed blocks (CRLF included). Setting env TA_SWAP_RESTORE=0 (or
 * swap.restore=false) disables the restore entirely.
 */

const RESTORE_ID = 'swap-marker-restore:restored';
const BEGIN_TOKEN = '// >>> typescript-anything: ';
const END_TOKEN = '// <<< typescript-anything: ';

function markBegin(id: string): string { return `${BEGIN_TOKEN}${id} >>>`; }
function markEnd(id: string): string { return `${END_TOKEN}${id} <<<`; }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface MarkerStats { begin: number; end: number; ids: string[]; unbalanced: string[] }

/** parse markers: CRLF-safe begin/end scan with a stack for balance detection. */
function countMarkers(text: string): MarkerStats {
  const beginRe = /^[ \t]*\/\/ >>> typescript-anything: ([a-z0-9:-]+) >>>[ \t]*\r?\n?/gm;
  const endRe = /^[ \t]*\/\/ <<< typescript-anything: ([a-z0-9:-]+) <<<[ \t]*\r?\n?/gm;
  const ids: string[] = [];
  const stack: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = beginRe.exec(text)) !== null) { const id = m[1] ?? ''; ids.push(id); stack.push(id); }
  const endIds: string[] = [];
  while ((m = endRe.exec(text)) !== null) endIds.push(m[1] ?? '');
  const unbalanced: string[] = [];
  for (const id of endIds) {
    const idx = stack.lastIndexOf(id);
    if (idx === -1) { unbalanced.push(`end without begin: ${id}`); continue; }
    stack.splice(idx, 1);
  }
  for (const id of stack) unbalanced.push(`begin without end: ${id}`);
  return { begin: ids.length, end: endIds.length, ids, unbalanced };
}

function stripMarkerBlocks(text: string, remove: (id: string) => boolean): { text: string; removed: number; removedIds: string[] } {
  const parts: string[] = [];
  let pos = 0;
  let removed = 0;
  const removedIds: string[] = [];
  for (;;) {
    const beginIdx = text.indexOf(BEGIN_TOKEN, pos);
    if (beginIdx === -1) break;
    const lineEnd = text.indexOf('\n', beginIdx);
    const header = text.slice(beginIdx, lineEnd === -1 ? text.length : lineEnd);
    const m = header.match(/^\/\/ >>> typescript-anything: ([a-z0-9:-]+) >>>/);
    if (!m) { pos = beginIdx + 1; continue; }
    const id = m[1] ?? '';
    const endToken = markEnd(id);
    const endIdx = text.indexOf(endToken, beginIdx);
    if (endIdx === -1) { pos = beginIdx + 1; continue; } // unterminated block: left untouched
    let cutEnd = endIdx + endToken.length;
    if (text[cutEnd] === '\n') cutEnd += 1;
    else if (text[cutEnd] === '\r' && text[cutEnd + 1] === '\n') cutEnd += 2;
    if (!remove(id)) { parts.push(text.slice(pos, cutEnd)); pos = cutEnd; continue; }
    parts.push(text.slice(pos, beginIdx));
    pos = cutEnd;
    removed++;
    removedIds.push(id);
  }
  parts.push(text.slice(pos));
  return { text: parts.join(''), removed, removedIds };
}

/** restore id set: swap-* family plus an explicit config list (swap.restoreIds). */
function restoreIdsFrom(raw: Record<string, unknown>): string[] {
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  const list = swap?.['restoreIds'];
  if (Array.isArray(list)) return list.filter((v): v is string => typeof v === 'string');
  return [];
}

/** disable env: TA_SWAP_RESTORE=0|off|false disables; swap.restore=false also disables. */
function restoreDisabled(raw: Record<string, unknown>): boolean {
  const env = typeof process === 'undefined' ? undefined : process.env['TA_SWAP_RESTORE'];
  if (env === '0' || env === 'off' || env === 'false') return true;
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  return swap?.['restore'] === false;
}

const transform: PortTransform = {
  id: RESTORE_ID,
  name: 'Marker restore (byte-exact)',
  description:
    'Parses marker blocks and strips swap-family blocks byte-exactly (CRLF aware, unterminated blocks untouched), appending a restore summary marker; disable via env TA_SWAP_RESTORE=0.',
  transform(source, evidence, ctx) {
    if (restoreDisabled(ctx.config.raw)) {
      ctx.log.info(`swap-marker-restore: disabled via TA_SWAP_RESTORE/config — '${evidence.file}' passed through unchanged`);
      return source;
    }
    if (source.includes(markBegin(RESTORE_ID))) {
      ctx.log.debug(`swap-marker-restore: '${evidence.file}' already restored — skipped (idempotent)`);
      return source;
    }
    const stats = countMarkers(source);
    for (const u of stats.unbalanced.slice(0, 5)) {
      ctx.log.warn(`swap-marker-restore: unbalanced marker in '${evidence.file}' (${u}) — unterminated blocks are left untouched`);
    }
    const extra = restoreIdsFrom(ctx.config.raw);
    const remove = (id: string): boolean => id.startsWith('swap-') || extra.includes(id);
    const stripped = stripMarkerBlocks(source, remove);
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    const lead = stripped.text === '' || stripped.text.endsWith('\n') ? '' : nl;
    const perId = new Map<string, number>();
    for (const id of stripped.removedIds) perId.set(id, (perId.get(id) ?? 0) + 1);
    const body: string[] = [
      `// marker-restore summary: blocks removed=${stripped.removed} (of ${stats.begin} begin markers parsed) in '${evidence.file}'`,
      `// per marker id: ${[...perId.entries()].map(([id, n]) => `${id}x${n}`).join(', ') || 'none'}`,
      `// bytes outside removed blocks are preserved exactly (crlf-restore: line endings untouched)`,
    ];
    if (stats.unbalanced.length > 0) {
      body.push(`// unbalanced (left untouched): ${stats.unbalanced.slice(0, 5).join('; ')}`);
    }
    const result = `${stripped.text}${lead}${markBegin(RESTORE_ID)}${nl}${body.join(nl)}${nl}${markEnd(RESTORE_ID)}${nl}`;
    ctx.log.table([
      { file: evidence.file, blocksRemoved: String(stripped.removed), unbalanced: String(stats.unbalanced.length) },
    ]);
    return result;
  },
};

const m: Module = {
  id: 'swap-marker-restore',
  name: 'Marker Restore',
  category: 'swap',
  description: 'Restores sources byte-exactly by parsing and stripping swap-family marker blocks (CRLF aware, unterminated blocks untouched), with an env/config kill switch and a restore summary marker.',
  keywords: ['marker', 'restore', 'strip', 'byte-exact', 'crlf'],
  features: [
    { id: 'swap-marker-restore:parse-markers', name: 'Parse markers', description: 'Begin/end marker lines are parsed with a balanced-stack scan that reports unterminated or orphaned blocks instead of guessing.', kind: 'detector' },
    { id: 'swap-marker-restore:restore', name: 'Restore', description: 'Every swap-family block (ids starting with swap-, plus config swap.restoreIds) is removed whole; a summary marker records per-id counts.', kind: 'transform' },
    { id: 'swap-marker-restore:crlf-aware', name: 'CRLF aware', description: 'Block removal consumes the trailing newline of each end marker in both CRLF and LF form, and every byte outside removed blocks is written back exactly as read.', kind: 'transform' },
    { id: 'swap-marker-restore:disable-env', name: 'Disable env', description: 'Setting TA_SWAP_RESTORE=0/off/false (or swap.restore=false in config) makes the transform a documented pass-through.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
