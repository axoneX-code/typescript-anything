import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * swap-freeze-bundle — the `ta freeze` command: writes a reproducibility
 * bundle of the port (manifest, cases, diff, gate artifacts, package.json,
 * and a config snapshot) into .ta/freeze/<stamp>/ with a sha256 checksum
 * per file. `ta freeze --verify` re-checks every checksum of the latest
 * (or --bundle) bundle, and `--keep <n>` prunes old bundles (retention).
 */

interface BundleEntry { path: string; bytes: number; sha256: string }
interface BundleManifest { createdAt: string; label?: string; files: BundleEntry[]; totalFiles: number; totalBytes: number }

const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

async function isBundleDir(dir: string): Promise<boolean> {
  try {
    await fsp.access(path.join(dir, 'bundle.json'));
    return true;
  } catch {
    return false;
  }
}

async function listBundles(freezeRoot: string): Promise<Array<{ name: string; mtime: number }>> {
  const out: Array<{ name: string; mtime: number }> = [];
  for (const name of await fsp.readdir(freezeRoot).catch(() => [] as string[])) {
    const dir = path.join(freezeRoot, name);
    if (!(await isBundleDir(dir))) continue; // only prune real bundles (retention safety)
    const st = await fsp.stat(dir).catch(() => null);
    if (st !== null && st.isDirectory()) out.push({ name, mtime: st.mtimeMs });
  }
  return out.sort((a, b) => b.mtime - a.mtime); // newest first
}

const freezeCommand: CommandSpec = {
  name: 'freeze',
  summary: 'Freeze a reproducibility bundle of the port + evidence cases, with sha256 checksums, verify, and retention.',
  usage: 'ta freeze [--label <name>] [--keep <n>] | ta freeze --verify [--bundle <dir>]',
  description:
    'Copies the port manifest, recorded cases, diff/gate artifacts, package.json, and a config snapshot into .ta/freeze/<stamp>/ and records a sha256 per file in bundle.json. --verify recomputes every checksum; --keep <n> prunes old bundles beyond the newest n.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const verify = args.flags['verify'] === true;
    const bundleFlag = typeof args.flags.bundle === 'string' ? String(args.flags.bundle) : null;
    const keepRaw = typeof args.flags.keep === 'string' ? String(args.flags.keep) : '5';
    const keep = Math.max(1, Number.parseInt(keepRaw, 10) || 5); // retention floor of 1
    const labelFlag = typeof args.flags.label === 'string' ? String(args.flags.label) : null;
    const label = labelFlag !== null ? labelFlag.replace(/[^a-z0-9-]+/gi, '-').slice(0, 40) : null;
    const root = ctx.config.root;
    const freezeRoot = path.resolve(root, ctx.config.artifactsDir, 'freeze');

    if (verify) {
      let dir: string | null = null;
      if (bundleFlag !== null) {
        dir = path.resolve(root, bundleFlag);
        if (!(await isBundleDir(dir))) { ctx.log.error(`freeze: no bundle.json in ${bundleFlag}`); return 1; }
      } else {
        const latest = (await listBundles(freezeRoot))[0];
        if (latest === undefined) { ctx.log.error(`freeze: no bundles under ${path.relative(root, freezeRoot)} — run \`ta freeze\` first`); return 1; }
        dir = path.join(freezeRoot, latest.name);
      }
      const text = await fsp.readFile(path.join(dir, 'bundle.json'), 'utf8').catch(() => null);
      if (text === null) { ctx.log.error('freeze: bundle.json unreadable'); return 2; }
      let manifest: BundleManifest;
      try {
        manifest = JSON.parse(text) as BundleManifest;
      } catch {
        ctx.log.error('freeze: bundle.json is not valid JSON'); return 2;
      }
      if (!Array.isArray(manifest.files)) { ctx.log.error('freeze: bundle.json has no files array'); return 2; }
      let bad = 0;
      for (const f of manifest.files) {
        const data = await fsp.readFile(path.join(dir, f.path), 'utf8').catch(() => null);
        if (data === null) { bad++; ctx.log.error(`verify: missing ${f.path}`); continue; }
        const digest = sha256(Buffer.from(data, 'utf8'));
        if (digest !== f.sha256) { bad++; ctx.log.error(`verify: checksum mismatch for ${f.path} (expected ${f.sha256}, got ${digest})`); }
      }
      if (bad > 0) { ctx.log.error(`freeze: ${bad}/${manifest.files.length} file(s) failed verification`); return 1; }
      ctx.log.info(`freeze: verified ${manifest.files.length} file(s) in ${path.relative(root, dir)} — all checksums match (unfreeze-verify ok)`);
      return 0;
    }

    const artifacts = ['manifest.json', 'cases.jsonl', 'diff.json', 'gate.json', 'analysis.json', 'bench.json'];
    const sources: Array<{ src: string; name: string }> = [];
    for (const a of artifacts) {
      const src = path.resolve(root, ctx.config.artifactsDir, a);
      if (await fsp.readFile(src, 'utf8').then(() => true, () => false)) sources.push({ src, name: a });
    }
    const pkgPath = path.join(root, 'package.json');
    if (await fsp.readFile(pkgPath, 'utf8').then(() => true, () => false)) sources.push({ src: pkgPath, name: 'package.json' });

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dirName = label !== null ? `${stamp}-${label}` : stamp;
    const bundleDir = path.join(freezeRoot, dirName);
    await fsp.mkdir(bundleDir, { recursive: true });

    const files: BundleEntry[] = [];
    for (const s of sources) {
      const data = await fsp.readFile(s.src).catch(() => null);
      if (data === null) continue;
      await fsp.writeFile(path.join(bundleDir, s.name), data);
      files.push({ path: s.name, bytes: data.byteLength, sha256: sha256(data) });
    }
    const configSnapshot = `${JSON.stringify({ capturedAt: new Date().toISOString(), raw: ctx.config.raw }, null, 2)}\n`; // config freeze
    await fsp.writeFile(path.join(bundleDir, 'ta-config.json'), configSnapshot, 'utf8');
    files.push({ path: 'ta-config.json', bytes: Buffer.byteLength(configSnapshot, 'utf8'), sha256: sha256(configSnapshot) });

    const manifest: BundleManifest = {
      createdAt: new Date().toISOString(),
      ...(label !== null ? { label } : {}),
      files,
      totalFiles: files.length,
      totalBytes: files.reduce((n, f) => n + f.bytes, 0),
    };
    await fsp.writeFile(path.join(bundleDir, 'bundle.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const bundles = await listBundles(freezeRoot); // retention: prune beyond --keep newest
    for (const old of bundles.slice(keep)) {
      await fsp.rm(path.join(freezeRoot, old.name), { recursive: true, force: true }).catch(() => undefined);
      ctx.log.info(`freeze: retention pruned old bundle ${old.name} (keep=${keep})`);
    }
    ctx.log.table([{ bundle: dirName, files: String(files.length), bytes: String(manifest.totalBytes), keep: String(keep) }]);
    ctx.log.info(`freeze: bundle written to ${path.relative(root, bundleDir)} — ${files.length} file(s), sha256 per file in bundle.json`);
    if (sources.length === 0) {
      ctx.log.warn('freeze: no port artifacts found (manifest/cases/diff/gate) — an explicitly near-empty bundle with only the config snapshot and package.json was written (documented empty)');
    }
    ctx.log.info('freeze: verify later with `ta freeze --verify`');
    return 0;
  },
};

const m: Module = {
  id: 'swap-freeze-bundle',
  name: 'Freeze Bundle',
  category: 'swap',
  description: 'Freezes a reproducibility bundle of the port and its evidence cases (ta freeze) with per-file sha256 checksums, an unfreeze-time verifier, and retention pruning of old bundles.',
  keywords: ['freeze', 'bundle', 'checksums', 'sha256', 'reproducibility'],
  features: [
    { id: 'swap-freeze-bundle:bundle', name: 'Bundle', description: 'Copies manifest/cases/diff/gate artifacts plus package.json and a config snapshot into .ta/freeze/<stamp>/ with a bundle.json manifest.', kind: 'command' },
    { id: 'swap-freeze-bundle:checksums', name: 'Checksums', description: 'Every bundled file gets a sha256 (and byte count) recorded in bundle.json so the bundle is tamper-evident.', kind: 'utility' },
    { id: 'swap-freeze-bundle:unfreeze-verify', name: 'Unfreeze verify', description: '`ta freeze --verify` recomputes every checksum of the latest (or --bundle) bundle and fails with per-file mismatches instead of a silent restore.', kind: 'check' },
    { id: 'swap-freeze-bundle:retention', name: 'Retention', description: '`--keep <n>` (default 5) prunes the oldest bundles after each freeze; only directories containing bundle.json are ever pruned.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(freezeCommand);
  },
};

export default m;
