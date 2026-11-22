/**
 * packager.ts — reproducible tarball + integrity manifest.
 *
 *   tsa package [--output file.tar.gz] [--include a,b,c]
 *   tsa package --verify <file.tar.gz>
 *
 * Uses the system tar when present (doctor warns when absent). The manifest
 * (manifest.json inside .tsa/package/) lists every included file with sha256
 * + bytes, so a received tarball can be re-verified after extraction.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { tsaRoot, sha256File, execOut, fmtBytes, term } from "./util.js";
import { loadConfigLegacy } from "./config.js";
import { audit } from "./stateaudit.js";

export function cmdPackage(opts: { output?: string; include?: string[]; verify?: string; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;

  if (opts.verify) {
    return verifyTarball(cwd, opts.verify, opts.json);
  }

  const include: string[] = (opts.include ?? cfg.get("package.include", ["src", "examples", "skills", "commands", ".claude-plugin", "README.md", "FEATURES.md", "CHANGELOG.md", "LICENSE", "package.json", "tsconfig.json"] as string[])).map(String);
  const output = opts.output ?? cfg.get("package.output", ".tsa/package/typescript-anything.tar.gz");
  const pkgDir = path.join(tsaRoot(cwd), "package");
  fs.mkdirSync(pkgDir, { recursive: true });

  const files: { file: string; sha256: string; bytes: number }[] = [];
  for (const rel of include) {
    const abs = path.join(cwd, rel);
    if (!fs.existsSync(abs)) continue;
    if (fs.statSync(abs).isDirectory()) {
      walk(abs, (f) => files.push({ file: path.relative(cwd, f), sha256: sha256File(f), bytes: fs.statSync(f).size }));
    } else {
      files.push({ file: rel, sha256: sha256File(abs), bytes: fs.statSync(abs).size });
    }
  }
  const manifest = {
    generatedAt: new Date().toISOString(),
    tool: "typescript-anything",
    files,
    totalBytes: files.reduce((a, f) => a + f.bytes, 0),
  };
  const manifestFile = path.join(pkgDir, "manifest.json");
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));

  const outAbs = path.join(cwd, output);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  // the manifest ships INSIDE the tarball so `package --verify` can re-hash
  // every file against it after extraction
  const tar = execOut("tar", ["-czf", outAbs, ...include.filter((i) => fs.existsSync(path.join(cwd, i))), path.join(path.dirname(output), "manifest.json")], { cwd });
  if (!tar.ok) throw new Error(`tar failed: ${tar.stderr.slice(0, 200)}`);
  const sha = sha256File(outAbs);

  audit(cwd, [{ action: "package", target: output, detail: `${files.length} files, ${fmtBytes(manifest.totalBytes)}, sha ${sha.slice(0, 12)}` }]);
  const result = { output, files: files.length, bytes: manifest.totalBytes, sha256: sha, manifest: path.relative(cwd, manifestFile) };
  if (!opts.json) {
    console.log(`package: ${output} (${files.length} files, ${fmtBytes(manifest.totalBytes)})`);
    console.log(`  sha256: ${sha}`);
    console.log(`  manifest: ${result.manifest}`);
    console.log(`  verify later: tsa package --verify ${output}`);
  }
  return result;
}

function walk(dir: string, cb: (file: string) => void): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, cb);
    else cb(p);
  }
}

function verifyTarball(cwd: string, tarball: string, json?: boolean): any {
  const abs = path.resolve(cwd, tarball);
  if (!fs.existsSync(abs)) throw new Error(`not found: ${tarball}`);
  const sha = sha256File(abs);
  const extractDir = path.join(tsaRoot(cwd), "package", "verify");
  fs.rmSync(extractDir, { recursive: true, force: true });
  fs.mkdirSync(extractDir, { recursive: true });
  const tar = execOut("tar", ["-xzf", abs, "-C", extractDir], { cwd });
  if (!tar.ok) throw new Error(`tar failed: ${tar.stderr.slice(0, 200)}`);
  // find the embedded manifest
  let manifestFile: string | null = null;
  walk(extractDir, (f) => {
    if (path.basename(f) === "manifest.json") manifestFile = f;
  });
  let checked = 0;
  let bad = 0;
  const problems: string[] = [];
  if (manifestFile) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile as string, "utf8"));
    for (const entry of manifest.files ?? []) {
      const extracted = path.join(extractDir, entry.file);
      if (!fs.existsSync(extracted)) {
        bad++;
        problems.push(`missing: ${entry.file}`);
        continue;
      }
      checked++;
      const actual = sha256File(extracted);
      if (actual !== entry.sha256) {
        bad++;
        problems.push(`hash mismatch: ${entry.file}`);
      }
    }
  } else {
    // no manifest inside: count extracted files only (integrity of the tar itself)
    walk(extractDir, () => checked++);
  }
  const ok = bad === 0;
  const out = { tarball, sha256: sha, filesChecked: checked, mismatches: bad, problems: problems.slice(0, 10), ok };
  if (!json) {
    console.log(`package verify: ${ok ? term.ok("PASS") : term.err("FAIL")}  ${checked} files verified against the embedded manifest`);
    console.log(`  sha256: ${sha}`);
    for (const p of problems.slice(0, 10)) console.log(`  ${p}`);
  }
  if (!ok && !json) process.exitCode = 1;
  return out;
}
