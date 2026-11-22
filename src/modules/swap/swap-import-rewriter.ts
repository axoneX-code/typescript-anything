import type { Module, PortTransform } from '../../types.js';

/**
 * swap-import-rewriter — rewrites import/export specifiers that still
 * point at the original dependency so they resolve to the port target.
 * Every rewritten statement is wrapped in a reversible marker block (id
 * swap-import-rewriter:rewrites): stripping that marker id removes the
 * rewrites wholesale (kill-switch) and every other byte of the source
 * stays untouched.
 */

const MARKER_ID = 'swap-import-rewriter:rewrites';
const SUMMARY_ID = 'swap-import-rewriter:summary';

function markBegin(id: string): string { return `// >>> typescript-anything: ${id} >>>`; }
function markEnd(id: string): string { return `// <<< typescript-anything: ${id} <<<`; }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

interface AliasEntry { from: string; to: string }

/** specifier-map: alias entries from config.raw — swap.importMap / swap-import-map, as a record or a {from,to}[] list. */
function readMap(raw: Record<string, unknown>): AliasEntry[] {
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  const candidates: unknown[] = [swap?.['importMap'], swap?.['specifiers'], raw['swap-import-map'], raw['importMap']];
  for (const c of candidates) {
    if (isRecord(c)) {
      const entries = Object.entries(c).filter((e): e is [string, string] => typeof e[1] === 'string');
      if (entries.length > 0) return entries.map(([from, to]) => ({ from, to }));
    }
    if (Array.isArray(c)) {
      const list: AliasEntry[] = [];
      for (const e of c) {
        if (isRecord(e) && typeof e['from'] === 'string' && typeof e['to'] === 'string') {
          list.push({ from: e['from'], to: e['to'] });
        }
      }
      if (list.length > 0) return list;
    }
  }
  return [];
}

/** dry-run switch: swap.dryRun / swap-dry-run / dryRun in config.raw. */
function readDryRun(raw: Record<string, unknown>): boolean {
  const swap = isRecord(raw['swap']) ? raw['swap'] : undefined;
  return swap?.['dryRun'] === true || raw['swap-dry-run'] === true || raw['dryRun'] === true;
}

/** Exact match, or '<from>/subpath' maps to '<to>/subpath'. */
function resolveSpec(spec: string, map: AliasEntry[]): AliasEntry | null {
  for (const e of map) {
    if (spec === e.from) return e;
    if (e.from !== '' && spec.startsWith(`${e.from}/`)) {
      return { from: e.from, to: `${e.to}${spec.slice(e.from.length)}` };
    }
  }
  return null;
}

const START_RE = /^[ \t]*(?:import|export)\b/;
const SPEC_RE = /\bfrom\s*(['"])([^'"\n]+)\1/;
const SIDE_RE = /^[ \t]*import\s*(['"])([^'"\n]+)\1[ \t]*;?[ \t]*$/;
const CALL_RE = /^[ \t]*import\s*\(\s*(['"])([^'"\n]+)\1/;

interface Planned { start: number; end: number; spec: string; quote: string; to: string; from: string }

/** Line-based scan of import/export statements that resolve against the map. */
function planRewrites(lines: string[], map: AliasEntry[]): Planned[] {
  const out: Planned[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!START_RE.test(lines[i] ?? '')) { i++; continue; }
    let j = i;
    let hit: { quote: string; spec: string } | null = null;
    while (j < lines.length && j - i < 60) {
      const line = lines[j] ?? '';
      const m = j === i ? (SIDE_RE.exec(line) ?? CALL_RE.exec(line)) : null;
      const f = SPEC_RE.exec(line);
      const use = f ?? m;
      if (use !== null) { hit = { quote: use[1] ?? '\'', spec: use[2] ?? '' }; break; }
      j++;
    }
    if (hit === null) { i++; continue; }
    // continuation guard: no function bodies / statements may sit inside an import statement
    let ok = true;
    for (let k = i; k <= j; k++) {
      const l = (lines[k] ?? '').trim();
      if (k > i && l === '') { ok = false; break; }
      if (/function\b|class\b|=>|return\b/.test(l)) { ok = false; break; }
      if (k < j && l.includes(';')) { ok = false; break; }
      if (k === i && l.includes('=') && !l.startsWith('import')) { ok = false; break; }
    }
    if (ok) {
      const entry = resolveSpec(hit.spec, map);
      if (entry) out.push({ start: i, end: j, spec: hit.spec, quote: hit.quote, to: entry.to, from: entry.from });
    }
    i = j + 1;
  }
  return out;
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Import rewriter (swap-in)',
  description:
    'Rewrites import/export specifiers from the original dependency to the port target, wrapping each rewritten statement in a reversible marker block; idempotent, CRLF-framed, with a dry-run mode that only logs.',
  transform(source, evidence, ctx) {
    if (source.includes(markBegin(MARKER_ID)) || source.includes(markBegin(SUMMARY_ID))) {
      ctx.log.debug(`swap-import-rewriter: '${evidence.file}' already rewritten — skipped (idempotent)`);
      return source;
    }
    const map = readMap(ctx.config.raw);
    if (map.length === 0) {
      ctx.log.debug('swap-import-rewriter: no specifier map configured (swap.importMap) — source passed through (documented empty map)');
      return source;
    }
    const lines = source.split('\n');
    const plans = planRewrites(lines, map);
    const nl = source.includes('\r\n') ? '\r\n' : '\n';
    const my = (s: string): string => (nl === '\r\n' ? `${s}\r` : s);
    if (readDryRun(ctx.config.raw)) {
      for (const p of plans) {
        ctx.log.info(`[dry-run] swap-import-rewriter: ${evidence.file} line ${p.start + 1}: '${p.spec}' -> '${p.to}'`);
      }
      ctx.log.info(`[dry-run] swap-import-rewriter: ${evidence.file}: ${plans.length} specifier(s) would be rewritten; source unchanged`);
      return source;
    }
    const out: string[] = [];
    let cursor = 0;
    for (const p of plans) {
      for (let k = cursor; k < p.start; k++) out.push(lines[k] ?? '');
      const needle = `${p.quote}${p.spec}${p.quote}`;
      const replacement = `${p.quote}${p.to}${p.quote}`;
      out.push(my(markBegin(MARKER_ID)));
      out.push(my(`// swap-import-rewrite: line ${p.start + 1}: '${p.spec}' -> '${p.to}' (alias '${p.from}'; restore: strip '${MARKER_ID}')`));
      for (let k = p.start; k <= p.end; k++) out.push((lines[k] ?? '').split(needle).join(replacement));
      out.push(my(markEnd(MARKER_ID)));
      cursor = p.end + 1;
    }
    for (let k = cursor; k < lines.length; k++) out.push(lines[k] ?? '');
    let result = out.join('\n');
    if (plans.length > 0) {
      const lead = result === '' || result.endsWith('\n') ? '' : nl;
      result = `${result}${lead}${markBegin(SUMMARY_ID)}${nl}` +
        `// import-rewrite summary: touched=${plans.length} specifier(s) rewritten in '${evidence.file}'${nl}` +
        `// aliases matched: ${[...new Set(plans.map((p) => p.from))].join(', ')}${nl}` +
        `// restore: strip marker id '${MARKER_ID}' — original .js sources are never modified${nl}` +
        `${markEnd(SUMMARY_ID)}${nl}`;
    }
    return result;
  },
};

const m: Module = {
  id: 'swap-import-rewriter',
  name: 'Import Rewriter',
  category: 'swap',
  description: 'Rewrites consumer import/export specifiers from the original dependency to the port, wrapping each rewrite in reversible markers and reporting the touched count; dry-run and idempotent.',
  keywords: ['swap', 'import', 'rewrite', 'specifier', 'alias'],
  features: [
    { id: 'swap-import-rewriter:specifier-map', name: 'Specifier map', description: 'Alias entries are read from config (swap.importMap / swap-import-map) as a record or {from,to}[] list; exact and subpath (<from>/x -> <to>/x) specifiers both resolve.', kind: 'transform' },
    { id: 'swap-import-rewriter:dry-run', name: 'Dry run', description: 'With swap.dryRun (or swap-dry-run) set, every planned rewrite is logged with its line number and the source is returned unchanged.', kind: 'utility' },
    { id: 'swap-import-rewriter:touched-count', name: 'Touched count', description: 'A summary marker block records how many specifiers were rewritten and which aliases matched, so the swap is auditable per file.', kind: 'detector' },
    { id: 'swap-import-rewriter:idempotent', name: 'Idempotent', description: 'When the rewrite markers are already present the file is skipped, so re-running the port never double-rewrites a source.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
