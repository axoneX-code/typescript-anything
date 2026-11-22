import { createHash, randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { promises as fsp, writeFileSync as fsWriteFileSync, mkdirSync as fsMkdirSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import type { SpawnOptions, SpawnResult, SourceFile } from './types.js';

export const DEFAULT_IGNORE = new Set([
  'node_modules', '.git', 'dist', '.ta', '.cache', 'coverage', '.next', 'build', 'out',
]);

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function fnv1aHex(data: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < data.length; i++) {
    h ^= data.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export async function walkFiles(root: string, ignore = DEFAULT_IGNORE): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  const recur = async (dir: string): Promise<void> => {
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (ignore.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await recur(full);
      else if (e.isFile()) {
        const rel = path.relative(root, full).replaceAll('\\', '/');
        let bytes = 0;
        let text = '';
        try {
          const buf = await fsp.readFile(full);
          bytes = buf.length;
          text = buf.toString('utf8');
        } catch { continue; }
        if (bytes > 4_000_000) continue; // skip huge blobs
        const ext = path.extname(e.name).slice(1).toLowerCase();
        out.push({
          path: rel,
          bytes,
          lines: text ? text.split('\n').length : 0,
          ext,
          isTypescript: ext === 'ts' || ext === 'tsx' || ext === 'mts' || ext === 'cts',
          text,
        });
      }
    }
  };
  await recur(root);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

export async function atomicWrite(file: string, data: string): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  await fsp.writeFile(tmp, data, 'utf8');
  await fsp.rename(tmp, file);
}

export function writeJsonlSync(file: string, rows: unknown[]): void {
  fsMkdirSync(path.dirname(file), { recursive: true });
  const body = rows.map((r) => JSON.stringify(r)).join('\n');
  fsWriteFileSync(file, (body ? body + '\n' : ''), 'utf8');
}

export async function appendJsonl(file: string, row: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.appendFile(file, JSON.stringify(row) + '\n', 'utf8');
}

export async function readJsonl(file: string): Promise<unknown[]> {
  let text: string;
  try { text = await fsp.readFile(file, 'utf8'); } catch { return []; }
  const rows: unknown[] = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try { rows.push(JSON.parse(t)); } catch { rows.push({ $malformed: t }); }
  }
  return rows;
}

export async function readJson(file: string): Promise<Record<string, unknown> | null> {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>; } catch { return null; }
}

export async function writeJson(file: string, data: unknown): Promise<void> {
  await atomicWrite(file, JSON.stringify(data, null, 2) + '\n');
}

export function spawnAsync(cmd: string, args: string[], opts: SpawnOptions = {}): Promise<SpawnResult> {
  const started = performance.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ? { ...process.env, ...opts.env } : undefined,
      windowsHide: true,
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }, opts.timeoutMs)
      : null;
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr + String(err), timedOut, durationMs: performance.now() - started });
    });
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, durationMs: performance.now() - started });
    });
  });
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function humanBytes(n: number): string {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)}GB`;
}

/** Dynamic import of a JS/TS-less entry with a clean failure mode. */
export async function tryImport(specifier: string): Promise<Record<string, unknown> | null> {
  try {
    const mod = await import(specifier);
    return mod as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

// ---------------------------------------------------------------------------
// Legacy v2 engine API (sync JSON io, port layout, stats, terminal rendering).
//
// The v2 engine (flat src/*.ts command files: analyze, bench, gate, diff, ...)
// depends on this surface. The v3 core above uses the async variants; the
// legacy-named sync equivalents below carry the "Sync"/"Legacy" suffix where
// the v3 name is already taken by an async function with different semantics.
// Bodies are preserved verbatim from v2 (see CHANGELOG / git history) so the
// legacy engine keeps its exact runtime behavior.
// ---------------------------------------------------------------------------

export const VERSION = "4.0.0";
export const ROOT_DIR = ".tsa";
export const TOOL_NAME = "typescript-anything";

// --- layout -----------------------------------------------------------------

export function tsaRoot(cwd: string = process.cwd()): string {
  return path.join(cwd, ROOT_DIR);
}

export function portsRoot(cwd: string = process.cwd()): string {
  return path.join(csaRoot(cwd), "ports");
}

/** `.tsa` root (kept as csaRoot to preserve the v0.1 helper name). */
function csaRoot(cwd: string): string {
  return path.join(cwd, ROOT_DIR);
}

export function resolvePortDir(idOrPath: string): string {
  if (fs.existsSync(idOrPath) && fs.statSync(idOrPath).isDirectory()) return path.resolve(idOrPath);
  const guess = path.join(portsRoot(), idOrPath);
  if (fs.existsSync(guess)) return guess;
  throw new Error(`port not found: ${idOrPath} (looked at ${guess})`);
}

export function listPortIds(cwd: string = process.cwd()): string[] {
  const root = portsRoot(cwd);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
}

// --- sync JSON / JSONL io (v2 semantics) ------------------------------------

export function readJsonlSync(file: string): any[] {
  const out: any[] = [];
  const text = fs.readFileSync(file, "utf8");
  for (const line of text.split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("//") || t.startsWith("#")) continue;
    out.push(JSON.parse(t));
  }
  return out;
}

export function writeJsonl(file: string, rows: unknown[]): void {
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

export function appendJsonlSync(file: string, rows: unknown[]): void {
  fs.appendFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

export function readJsonSync(file: string): any {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export function writeJsonSync(file: string, v: unknown): void {
  fs.writeFileSync(file, JSON.stringify(v, null, 2));
}

/** Atomic write: tmp file + rename, so a crash never truncates state. */
export function writeJsonAtomic(file: string, v: unknown): void {
  const tmp = file + ".tmp." + randomBytes(4).toString("hex");
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, file);
}

// --- port meta ----------------------------------------------------------------

export interface Meta {
  id: string;
  unit?: string;
  module?: string;
  lang?: string;
  functions?: { name: string; arity: number }[];
  recorded?: number;
  recordedAt?: string;
  floatTolerance?: number;
  originalBench?: { [fn: string]: number };
  enabled?: boolean;
  canaryPct?: number;
  createdAt?: string;
  version?: number;
}

export function readMeta(portDir: string): Meta {
  const f = path.join(portDir, "meta.json");
  if (!fs.existsSync(f)) throw new Error(`no meta.json in ${portDir}; run tsa bridge first`);
  return readJsonSync(f);
}

export function writeMeta(portDir: string, meta: Meta): void {
  writeJsonSync(path.join(portDir, "meta.json"), meta);
}

// --- process spawning (synchronous, v2 semantics) ------------------------------

export function spawnNode(args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 10 * 60 * 1000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { ok: r.status === 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export function execOut(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): { ok: boolean; code: number; stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  const code = r.status === null ? (r.error ? 127 : 124) : r.status;
  return { ok: code === 0, code, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

// --- port compiling (typescript transpile) ------------------------------------

/** Transpile a TypeScript port file to CommonJS next to it. Returns the js path. */
export function compilePort(portDir: string): string {
  const tsPath = path.join(portDir, "port.ts");
  if (!fs.existsSync(tsPath)) throw new Error(`missing ${tsPath}`);
  let ts: any;
  try {
    ts = require("typescript");
  } catch {
    throw new Error("the 'typescript' package must be installed to transpile ports");
  }
  const src = fs.readFileSync(tsPath, "utf8");
  const out = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, strict: false },
    fileName: "port.ts",
  });
  const diagnostics: any[] = out.diagnostics ?? [];
  if (diagnostics.length > 0) {
    const msgs = diagnostics.map((d) => (typeof d.messageText === "string" ? d.messageText : d.messageText.messageText));
    throw new Error(`port.ts does not compile: ${msgs.join("; ")}`);
  }
  const jsPath = path.join(portDir, "port.compiled.js");
  fs.writeFileSync(jsPath, out.outputText);
  return jsPath;
}

// --- hashing (FNV-1a fingerprints + SHA-256) -----------------------------------

/** 32-bit FNV-1a over raw bytes, hex — used for compact source fingerprints. */
export function fnv1a32(text: string | Buffer): string {
  let h = 0x811c9dc5;
  const buf = typeof text === "string" ? Buffer.from(text, "utf8") : text;
  for (let i = 0; i < buf.length; i++) {
    h ^= buf[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

export function sha256File(file: string): string {
  return sha256Hex(fs.readFileSync(file));
}

// --- lines ----------------------------------------------------------------------

export function countLines(file: string): number {
  const t = fs.readFileSync(file, "utf8");
  const lines = t.split("\n");
  let n = 0;
  let inBlock = false;
  for (const line of lines) {
    const l = line.trim();
    if (inBlock) {
      if (l.includes("*/")) inBlock = false;
      continue;
    }
    if (l.startsWith("/*")) {
      if (!l.includes("*/")) inBlock = true;
      continue;
    }
    if (l.startsWith("//")) continue;
    if (l.length > 0) n++;
  }
  return n;
}

// --- statistics (no dependencies; used by bench and reports) --------------------

export function quantile(nums: number[], q: number): number {
  if (nums.length === 0) return NaN;
  const s = nums.slice().sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return s[lo];
  return s[lo] * (hi - pos) + s[hi] * (pos - lo);
}

export function mean(nums: number[]): number {
  if (nums.length === 0) return NaN;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

export function variance(nums: number[]): number {
  if (nums.length < 2) return NaN;
  const m = mean(nums);
  return nums.reduce((a, b) => a + (b - m) * (b - m), 0) / (nums.length - 1);
}

export function stdev(nums: number[]): number {
  const v = variance(nums);
  return Number.isNaN(v) ? NaN : Math.sqrt(v);
}

/** Coefficient of variation (relative dispersion). */
export function cv(nums: number[]): number {
  const m = mean(nums);
  const s = stdev(nums);
  if (!Number.isFinite(m) || m === 0 || !Number.isFinite(s)) return NaN;
  return s / Math.abs(m);
}

/** Count of outliers by the 1.5*IQR rule. */
export function iqrOutliers(nums: number[]): number {
  if (nums.length < 4) return 0;
  const q1 = quantile(nums, 0.25);
  const q3 = quantile(nums, 0.75);
  const iqr = q3 - q1;
  const lo = q1 - 1.5 * iqr;
  const hi = q3 + 1.5 * iqr;
  return nums.filter((n) => n < lo || n > hi).length;
}

/** Welch's t-test: returns two-sided p-value (normal approximation, conservative enough for bench verdicts). */
export function welchTTest(a: number[], b: number[]): { t: number; df: number; p: number } {
  const na = a.length;
  const nb = b.length;
  const va = variance(a);
  const vb = variance(b);
  if (na < 2 || nb < 2) return { t: NaN, df: NaN, p: 1 };
  const ma = mean(a);
  const mb = mean(b);
  const sea = va / na;
  const seb = vb / nb;
  const t = (ma - mb) / Math.sqrt(sea + seb);
  const df = Math.pow(sea + seb, 2) / ((sea * sea) / (na - 1) + (seb * seb) / (nb - 1));
  // normal approximation of Student-t (slightly liberal at small df; bench
  // verdicts use it as guidance, not gospel)
  const p = 2 * (1 - stdNormalCdf(Math.abs(t)));
  return { t, df, p: Math.min(1, Math.max(0, p)) };
}

/** Standard normal CDF via erf (Abramowitz-Stegun 7.1.26). */
export function stdNormalCdf(z: number): number {
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

// --- formatting ------------------------------------------------------------------

export function fmtX(x: number): string {
  if (!isFinite(x)) return "n/a";
  if (x >= 100) return x.toFixed(0) + "x";
  if (x >= 10) return x.toFixed(1) + "x";
  return x.toFixed(2) + "x";
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n)) return "n/a";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return v.toFixed(v >= 100 || i === 0 ? 0 : 1) + " " + units[i];
}

export function fmtPct(x: number, digits = 1): string {
  if (!Number.isFinite(x)) return "n/a";
  return (100 * x).toFixed(digits) + "%";
}

export function ellipsis(s: string, max = 100): string {
  return s.length <= max ? s : s.slice(0, max - 3) + "...";
}

// --- terminal colors (NO_COLOR / non-TTY aware) ----------------------------------

const colorEnabled = process.env.NO_COLOR === undefined && process.stdout.isTTY === true;

export const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  gray: "\x1b[90m",
};

export function c(code: string, s: string): string {
  return colorEnabled ? code + s + ANSI.reset : s;
}

export const term = {
  ok: (s: string) => c(ANSI.green, s),
  warn: (s: string) => c(ANSI.yellow, s),
  err: (s: string) => c(ANSI.red, s),
  info: (s: string) => c(ANSI.cyan, s),
  dim: (s: string) => c(ANSI.gray, s),
  bold: (s: string) => c(ANSI.bold, s),
  mark: (passed: boolean) => (passed ? c(ANSI.green, "PASS") : c(ANSI.red, "FAIL")),
};

/** ASCII bar: [#####-----] 52% */
export function bar(n: number, total: number, width = 20): string {
  const filled = total <= 0 ? 0 : Math.round((n / total) * width);
  return "[" + "#".repeat(Math.max(0, Math.min(width, filled))) + "-".repeat(Math.max(0, width - filled)) + "]";
}

/** Fixed-width column table renderer. */
export function table(rows: (string | number)[][], opts: { header?: boolean; widths?: number[] } = {}): string {
  const widths: number[] = [];
  const text = rows.map((r) => r.map((cell) => String(cell)));
  for (let i = 0; i < text[0].length; i++) {
    widths[i] = Math.max(...text.map((r) => r[i].length)) + 2;
  }
  const lines = text.map((r) => r.map((cell, i) => cell.padEnd(widths[i])).join("").trimEnd());
  if (opts.header) {
    const sep = widths.map((w) => "-".repeat(w - 1)).join("+");
    lines.splice(1, 0, sep);
  }
  return lines.join("\n");
}

// --- escaping for report renderers ----------------------------------------------

export function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function csvCell(s: string | number): string {
  const v = String(s);
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

export function mdEscape(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

// --- file listing -----------------------------------------------------------------

/** Sorted list of files under root (filtered by ext), skipping ignored dirs. */
export function listFiles(root: string, exts: string[], skip: string[] = ["node_modules", ".git", ROOT_DIR, "target", "__pycache__", ".fast"]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!skip.includes(e.name)) walk(path.join(dir, e.name));
      } else if (exts.some((x) => e.name.endsWith(x))) {
        out.push(path.join(dir, e.name));
      }
    }
  };
  walk(root);
  return out.sort();
}

// --- deterministic PRNG (mulberry32) ----------------------------------------------

/** Deterministic PRNG (mulberry32) implementing contracts.Rnd. */
export class Mulberry32 {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(this.next() * arr.length)];
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  str(n: number): string {
    const pool = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 \t-_.,;:!?" ;
    let out = "";
    for (let i = 0; i < n; i++) out += pool[Math.floor(this.next() * pool.length)];
    return out;
  }
  hex(n: number): string {
    let out = "";
    for (let i = 0; i < n; i++) out += "0123456789abcdef"[Math.floor(this.next() * 16)];
    return out;
  }
  float(): number {
    const sign = this.bool() ? 1 : -1;
    const mag = Math.pow(2, this.int(-1074, 1023));
    return sign * mag * this.next();
  }
  bigInt(bits: number): bigint {
    let v = 0n;
    for (let i = 0; i < bits; i += 8) v = (v << 8n) | BigInt(this.int(0, 255));
    return v;
  }
  date(): Date {
    if (this.bool(0.08)) return new Date(NaN);
    const ms = this.int(-62135596800000, 8640000000000000 - 1);
    return new Date(ms);
  }
  bytes(n: number): Uint8Array {
    const b = new Uint8Array(n);
    for (let i = 0; i < n; i++) b[i] = this.int(0, 255);
    return b;
  }
}
