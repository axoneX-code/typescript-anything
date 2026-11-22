/**
 * recorded-from.json fingerprint. rust-anything uses FNV-1a-64 for stability
 * across Rust versions; here we use SHA-256 via node:crypto for the same
 * guarantee: the fingerprint of a unit's source files must be stable per
 * platform and must change whenever any source byte changes.
 *
 *   fingerprint = sha256( for each path-sorted file: relpath \0 contents \0 )
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

const IGNORED_DIRS = new Set(["node_modules", "target", ".git", "__pycache__", ".tsa", ".fast", ".rust-anything"]);

export interface RecordedFrom {
  unit: string;
  files: number;
  fingerprint: string;
  sources: string[];
  baseDir: string;
  recordedAt?: string;
}

export function listSourceFiles(root: string, extra?: string[]): string[] {
  const acc: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (!IGNORED_DIRS.has(e.name)) walk(path.join(dir, e.name));
      } else if (e.isFile()) {
        acc.push(path.join(dir, e.name));
      }
    }
  };
  if (fs.existsSync(root) && fs.statSync(root).isFile()) {
    acc.push(root);
  } else if (fs.existsSync(root)) {
    walk(root);
  }
  for (const e of extra ?? []) if (fs.existsSync(e)) acc.push(e);
  return acc;
}

export function fingerprintFiles(files: string[], baseDir: string): string {
  const rel = files
    .map((f) => path.resolve(f))
    .sort()
    .map((f) => path.relative(path.resolve(baseDir), f).replace(/\\/g, "/"));
  const h = crypto.createHash("sha256");
  for (const r of rel) {
    h.update(r);
    h.update("\0");
    h.update(fs.readFileSync(path.resolve(baseDir, r)));
    h.update("\0");
  }
  return h.digest("hex");
}

export function writeRecordedFrom(portDir: string, unit: string, files: string[], baseDir: string): RecordedFrom {
  const rf: RecordedFrom = {
    unit,
    files: files.length,
    fingerprint: fingerprintFiles(files, baseDir),
    sources: files.map((f) => path.relative(path.resolve(baseDir), path.resolve(f)).replace(/\\/g, "/")).sort(),
    baseDir: path.resolve(baseDir),
    recordedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(portDir, "recorded-from.json"), JSON.stringify(rf, null, 2));
  return rf;
}

export function readRecordedFrom(portDir: string): RecordedFrom | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(portDir, "recorded-from.json"), "utf8"));
  } catch {
    return null;
  }
}

/** true when the sources have changed since recording (caller should re-record). */
export function isStale(portDir: string, baseDirFallback: string): { stale: boolean; saved?: string; current?: string } {
  const rf = readRecordedFrom(portDir);
  if (!rf) return { stale: false };
  const base = path.resolve(rf.baseDir ?? baseDirFallback);
  const files = rf.sources.map((s) => path.join(base, s)).filter((f) => fs.existsSync(f));
  if (files.length !== rf.files) return { stale: true, saved: rf.fingerprint };
  const current = fingerprintFiles(files, base);
  return { stale: current !== rf.fingerprint, saved: rf.fingerprint, current };
}
