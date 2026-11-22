import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Corpus, Module, Rng } from '../../types.js';
import { nowIso, writeJson } from '../../util.js';

/**
 * fs-symlink-safety — the `ta symlink-audit` command: walks the project,
 * reads every symlink target, resolves it, and checks the resolved path
 * stays inside the project root. Escapes are error findings; broken links
 * are warnings. The full report is written to .ta/symlink-audit.json.
 */

const ESCAPE_TARGETS = [
  '../../outside-project', '/etc/passwd', 'a/../../../b', '..', '.', '',
  '\u202e/evil', 'inner/../inner', '//deep//path', '~/secrets',
] as const;

const escapeTargetsCorpus: Corpus = {
  id: 'fs-symlink-safety:escape-targets',
  name: 'Symlink escape targets',
  category: 'fs',
  description: 'Symlink target strings that torture resolution: .. chains, absolute paths, empty, tilde, RTL-override names, and redundant separators.',
  generate(rng: Rng): unknown {
    const target = rng.pick(ESCAPE_TARGETS);
    return {
      target,
      isAbsolute: path.isAbsolute(target),
      dotSegments: target.split('/').filter((s) => s === '..').length,
      separators: target.split('/').length - 1,
      from: rng.pick(['src/link', 'lib/a/b/link', 'link']),
      resolvedSample: path.resolve('/proj/root/src', target),
      escaped: !isInside('/proj/root', path.resolve('/proj/root/src', target)),
    };
  },
};

/** Containment check: candidate equals root or lives strictly beneath it. */
export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

interface SymlinkRow { rel: string; target: string }

async function walkSymlinks(root: string): Promise<SymlinkRow[]> {
  const out: SymlinkRow[] = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!e.isSymbolicLink()) continue;
      try {
        out.push({ rel: path.relative(root, full).replaceAll('\\', '/'), target: await fsp.readlink(full) });
      } catch { /* raced away between readdir and readlink */ }
    }
  }
  return out;
}

const symlinkAuditCommand: CommandSpec = {
  name: 'symlink-audit',
  summary: 'Walk the project symlinks: resolved targets must stay inside the root (errors on escapes) and broken links are warnings; writes .ta/symlink-audit.json.',
  usage: 'ta symlink-audit [--root <dir>]',
  run: async (args, ctx: CliContext) => {
    const root = typeof args.flags.root === 'string' ? path.resolve(ctx.config.root, String(args.flags.root)) : ctx.config.root;
    const links = await walkSymlinks(root);

    const escapes: Array<{ link: string; target: string; resolved: string }> = [];
    const broken: Array<{ link: string; target: string }> = [];
    for (const l of links) {
      const linkAbs = path.join(root, l.rel);
      // resolve-containment: resolve the target against the link's own directory
      const resolved = path.resolve(path.dirname(linkAbs), l.target);
      if (!isInside(root, resolved)) {
        escapes.push({ link: l.rel, target: l.target, resolved });
        continue;
      }
      const st = await fsp.stat(linkAbs).catch(() => null);      // follows the link — broken-warn
      if (st === null) broken.push({ link: l.rel, target: l.target });
    }

    await writeJson(path.join(ctx.config.artifactsDir, 'symlink-audit.json'), {
      version: 1,
      ts: nowIso(),
      root,
      scanned: links.length,
      escapes,
      broken,
      ok: escapes.length === 0,
    });

    for (const e of escapes) {
      ctx.log.error(`symlink escape: ${e.link} -> ${e.target} resolves to ${e.resolved} (outside the project root)`);
    }
    for (const b of broken) {
      ctx.log.warn(`broken symlink: ${b.link} -> ${b.target} (target missing)`);
    }

    ctx.log.table([{ scanned: String(links.length), escapes: String(escapes.length), broken: String(broken.length), root }]);
    if (escapes.length > 0) {
      ctx.log.error(`symlink audit failed: ${escapes.length} link(s) escape the project root — see ${path.join(ctx.config.artifactsDir, 'symlink-audit.json')}`);
      return 1;
    }
    ctx.log.info(`symlink audit passed: ${links.length} symlink(s) checked, ${broken.length} broken (warned), none escape the root`);
    return 0;
  },
};

const m: Module = {
  id: 'fs-symlink-safety',
  name: 'Symlink Safety Audit',
  category: 'watch',
  description: 'Walks project symlinks and verifies via path.resolve containment that every target stays inside the root, reporting escapes as errors and broken links as warnings to .ta/symlink-audit.json.',
  keywords: ['symlink', 'containment', 'escape', 'audit', 'traversal'],
  features: [
    { id: 'fs-symlink-safety:resolve-containment', name: 'Resolve containment', description: 'Each link target is resolved against the link directory and checked with path.relative: equal to root or strictly beneath it.', kind: 'command' },
    { id: 'fs-symlink-safety:escape-detect', name: 'Escape detect', description: 'Links resolving outside the root (absolute targets, .. chains, home shorthands) are reported as error findings and fail the audit.', kind: 'command' },
    { id: 'fs-symlink-safety:broken-warn', name: 'Broken warn', description: 'Inside-root links whose target no longer exists are reported as warnings, not errors.', kind: 'command' },
    { id: 'fs-symlink-safety:report-write', name: 'Report write', description: 'The scanned count, escape list with resolved paths, and broken list are written to .ta/symlink-audit.json.', kind: 'command' },
    { id: 'fs-symlink-safety:escape-targets', name: 'Escape targets corpus', description: 'A fuzz corpus of symlink target strings — .. chains, absolute paths, empty, tilde, RTL-override names — with their computed escape verdicts.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCommand(symlinkAuditCommand);
    ctx.registerCorpus(escapeTargetsCorpus);
  },
};

export default m;
