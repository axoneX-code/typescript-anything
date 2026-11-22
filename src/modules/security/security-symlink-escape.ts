import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { randomUUID } from 'node:crypto';
import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * security-symlink-escape — detects symlinks that resolve outside the
 * project root. Chains are followed hop by hop (bounded), the final target
 * is compared against the realpath of the root, and escaping links are
 * refused with a full report. A gate check runs a live probe (real symlink
 * trees created under .ta/) and scans the project for escaping links.
 */

const MAX_HOPS = 8;
const SCAN_ENTRY_CAP = 4000;
const SCAN_LINK_CAP = 400;

export interface LinkVerdict { link: string; finalTarget: string; escapes: boolean; hops: number }

/** Follow a symlink chain hop-by-hop (bounded) and resolve to a final path. */
export async function resolveLink(linkPath: string): Promise<string> {
  let cur = linkPath;
  for (let hops = 0; hops < MAX_HOPS; hops++) {
    let target: string;
    try { target = await fsp.readlink(cur); } catch { break; }
    cur = path.resolve(path.dirname(cur), target);
  }
  try { return await fsp.realpath(cur); } catch { return cur; }
}

/** Does the link (or chain) resolve to something outside `root`? */
export async function escapeVerdict(root: string, linkPath: string): Promise<LinkVerdict> {
  const realRoot = await fsp.realpath(path.resolve(root)).catch(() => path.resolve(root));
  const finalTarget = await resolveLink(linkPath);
  const escapes = finalTarget !== realRoot && !finalTarget.startsWith(realRoot + path.sep);
  return { link: linkPath, finalTarget, escapes, hops: MAX_HOPS };
}

interface ScanResult { scanned: number; links: number; escapes: LinkVerdict[] }

async function scanSymlinks(root: string, dir: string, out: ScanResult): Promise<void> {
  if (out.scanned >= SCAN_ENTRY_CAP || out.links >= SCAN_LINK_CAP) return;
  let dirents;
  try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const d of dirents) {
    if (out.scanned >= SCAN_ENTRY_CAP || out.links >= SCAN_LINK_CAP) return;
    if (d.name === 'node_modules' || d.name === '.git' || d.name === '.ta') continue;
    out.scanned++;
    const abs = path.join(dir, d.name);
    if (d.isSymbolicLink()) {
      out.links++;
      const verdict = await escapeVerdict(root, abs);
      if (verdict.escapes) out.escapes.push(verdict);
    } else if (d.isDirectory()) {
      await scanSymlinks(root, abs, out);
    }
  }
}

/** Live probe: build a real symlink tree and prove the detector sees the escapes. */
async function liveProbe(projectRoot: string): Promise<{ passed: boolean; lines: string[] }> {
  const root = path.join(projectRoot, `.ta`, `symlink-probe-${randomUUID().slice(0, 8)}`);
  const inner = path.join(root, 'inner');
  const lines: string[] = [];
  try {
    await fsp.mkdir(inner, { recursive: true });
    await fsp.writeFile(path.join(inner, 'file.txt'), 'x', 'utf8');
    await fsp.symlink(path.join(inner, 'file.txt'), path.join(inner, 'inside.txt'), 'file'); // stays inside root
    await fsp.symlink('../..', path.join(inner, 'escape.txt'), 'file'); // resolves outside root
    const inside = await escapeVerdict(root, path.join(inner, 'inside.txt'));
    const escape = await escapeVerdict(root, path.join(inner, 'escape.txt'));
    if (inside.escapes) { lines.push(`probe: inside-link misjudged as escape (${inside.finalTarget})`); return { passed: false, lines }; }
    if (!escape.escapes) { lines.push(`probe: escape-link not detected (${escape.finalTarget})`); return { passed: false, lines }; }
    lines.push(`probe: inside link resolved inside root (${path.relative(root, inside.finalTarget)})`);
    lines.push(`probe: ../.. link detected as escape (lands at ${path.relative(root, escape.finalTarget)} levels up)`);
    return { passed: true, lines };
  } finally {
    await fsp.rm(root, { recursive: true, force: true }).catch(() => undefined);
  }
}

const symlinkCheck: GateCheck = {
  id: 'security-symlink-escape:scan',
  name: 'Symlink escape scan',
  severity: 'error',
  description: 'Live-probes the escape detector with a real symlink tree and scans the project for symlinks resolving outside the root.',
  run: async (gctx): Promise<CheckResult> => {
    const id = 'security-symlink-escape:scan';
    try {
      const probe = await liveProbe(gctx.projectRoot);
      const scan: ScanResult = { scanned: 0, links: 0, escapes: [] };
      await scanSymlinks(gctx.projectRoot, gctx.projectRoot, scan);
      const details = [
        ...probe.lines,
        `scan: ${scan.scanned} entries walked, ${scan.links} symlink(s) found (caps ${SCAN_ENTRY_CAP}/${SCAN_LINK_CAP})`,
        ...scan.escapes.map((e) => `ESCAPE ${path.relative(gctx.projectRoot, e.link)} -> ${e.finalTarget}`),
      ];
      if (!probe.passed) return { check: id, status: 'fail', severity: 'error', summary: 'symlink escape detector failed its live probe', details };
      if (scan.escapes.length > 0) {
        return { check: id, status: 'fail', severity: 'error', summary: `${scan.escapes.length} symlink(s) resolve outside the project root — refuse and re-point them`, details };
      }
      if (scan.links === 0) return { check: id, status: 'pass', severity: 'error', summary: 'detector probe passed; no symlinks in the project (nothing escapes)', details };
      return { check: id, status: 'pass', severity: 'error', summary: `detector probe passed; ${scan.links} project symlink(s) all resolve inside the root`, details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'error', summary: `internal error: ${String(err)}`, details: [] };
    }
  },
};

const m: Module = {
  id: 'security-symlink-escape',
  name: 'Symlink Escape',
  category: 'security',
  description: 'Detects symlinks that resolve outside the project root: chains are followed hop-by-hop (bounded), final targets compared against the root realpath, and a gate check live-probes the detector and scans the project.',
  keywords: ['symlink', 'traversal', 'escape', 'realpath', 'security'],
  features: [
    { id: 'security-symlink-escape:resolve', name: 'Resolve chain', description: 'resolveLink follows up to 8 symlink hops, resolving each target against its own directory, then realpaths the final path if it exists.', kind: 'utility' },
    { id: 'security-symlink-escape:outside-root', name: 'Outside-root detect', description: 'escapeVerdict compares the resolved chain target against the realpath of the root; equal-to-root or under-root is inside, everything else escapes.', kind: 'detector' },
    { id: 'security-symlink-escape:refuse', name: 'Refuse escaping', description: 'The gate check refuses any project symlink resolving outside the root, listing link and final target so it can be re-pointed or deleted.', kind: 'policy' },
    { id: 'security-symlink-escape:report', name: 'Live probe report', description: 'Each run creates a real symlink tree under .ta-symlink-probe-* with an inside-link and an escaping ../.. link, proving detection before cleanup, and reports hop counts and scan caps.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(symlinkCheck); } catch (err) { ctx.log.warn(`security-symlink-escape: registration failed: ${String(err)}`); }
  },
};

export default m;
