import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-io-matrix — a report section counting fs/net/syscall-style call
 * sites across the project source: it walks the repo (node_modules, dot
 * dirs, dist excluded, capped at 400 files), classifies each `.method(`
 * invocation against bucket-specific name tables plus bare `fetch(`, and
 * renders the per-file matrix with IO density per 100 lines.
 */

const FS_NAMES = new Set(['readFile', 'readFileSync', 'writeFile', 'writeFileSync', 'appendFile', 'appendFileSync', 'open', 'openSync', 'close', 'closeSync', 'stat', 'statSync', 'lstat', 'lstatSync', 'fstat', 'mkdir', 'mkdirSync', 'readdir', 'readdirSync', 'rm', 'rmSync', 'rmdir', 'rmdirSync', 'unlink', 'unlinkSync', 'rename', 'renameSync', 'copyFile', 'copyFileSync', 'truncate', 'chmod', 'chmodSync', 'realpath', 'realpathSync', 'createReadStream', 'createWriteStream', 'watch', 'exists', 'existsSync', 'utimes', 'symlink', 'link', 'readlink', 'access', 'accessSync']);
const NET_NAMES = new Set(['connect', 'createServer', 'createConnection', 'listen', 'request', 'lookup', 'resolve4', 'resolve6', 'resolveTxt', 'setSocketTimeout']);
const SYS_NAMES = new Set(['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork', 'kill', 'exit', 'chdir', 'uptime', 'hostname', 'tmpdir', 'homedir', 'loadavg', 'freemem', 'totalmem']);
const CALL_RE = /\.([A-Za-z_$][\w$]*)\s*\(/g;
const BARE_FETCH_RE = /\bfetch\s*\(/g;
const MAX_FILES = 400;
const MAX_BYTES = 1024 * 1024;

type Counts = { file: string; fs: number; net: number; sys: number; lines: number };

async function walk(dir: string, depth: number, out: string[]): Promise<void> {
  if (out.length >= MAX_FILES || depth > 8) return;
  let ents;
  try {
    ents = await fsp.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (out.length >= MAX_FILES) return;
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build' || e.name === 'coverage') continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await walk(abs, depth + 1, out);
    else if (/\.(js|mjs|cjs|ts|tsx|cts|mts)$/.test(e.name)) out.push(abs);
  }
}

async function classifyFile(abs: string, root: string): Promise<Counts | null> {
  let text: string;
  try {
    const st = await fsp.stat(abs);
    if (st.size > MAX_BYTES) return null;
    text = await fsp.readFile(abs, 'utf8');
  } catch {
    return null;
  }
  const c: Counts = { file: path.relative(root, abs).replace(/\\/g, '/'), fs: 0, net: 0, sys: 0, lines: text.split('\n').length };
  for (const m of text.matchAll(CALL_RE)) {
    const id = m[1] ?? '';
    if (FS_NAMES.has(id)) c.fs += 1;
    else if (NET_NAMES.has(id)) c.net += 1;
    else if (SYS_NAMES.has(id)) c.sys += 1;
  }
  c.net += (text.match(BARE_FETCH_RE) ?? []).length; // bare fetch( is net IO
  if (c.fs + c.net + c.sys === 0) return null;
  return c;
}

const ioMatrixSection: ReporterSection = {
  id: 'profile-io-matrix',
  title: 'IO matrix',
  order: 660,
  description: 'fs/net/syscall-style call-site counts and per-file IO density from a capped source scan.',
  render: async (rctx): Promise<string> => {
    const files: string[] = [];
    await walk(rctx.config.root, 0, files);
    if (files.length === 0) return '_No readable source files under the project root — the IO matrix is empty._';
    const rows: Counts[] = [];
    for (const abs of files.slice(0, MAX_FILES)) {
      const c = await classifyFile(abs, rctx.config.root);
      if (c !== null) rows.push(c);
    }
    if (rows.length === 0) return '_No fs/net/sys call sites found in the scanned source — no IO to classify._';
    const totFs = rows.reduce((a, r) => a + r.fs, 0);
    const totNet = rows.reduce((a, r) => a + r.net, 0);
    const totSys = rows.reduce((a, r) => a + r.sys, 0);
    const top = [...rows].sort((a, b) => b.fs + b.net + b.sys - (a.fs + a.net + a.sys)).slice(0, 10);
    const lines: string[] = [];
    lines.push('### IO matrix');
    lines.push('');
    lines.push(`- ${files.length} source files scanned (cap ${MAX_FILES}, dot dirs / node_modules / dist excluded) — ${totFs} fs, ${totNet} net, ${totSys} sys call sites across ${rows.length} files with IO`);
    lines.push('');
    lines.push('| file | fs | net | sys | total | per 100 lines |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const r of top) {
      const total = r.fs + r.net + r.sys;
      const density = r.lines > 0 ? Math.round((total / r.lines) * 1000) / 10 : 0;
      lines.push(`| ${r.file} | ${r.fs} | ${r.net} | ${r.sys} | ${total} | ${density} |`);
    }
    lines.push('');
    lines.push('- classification: fs = fs module method names, net = net/dns/http method names plus bare `fetch(`, sys = child_process/os/process syscall-style names (spawn, exec, kill, exit, uptime, ...)');
    lines.push('');
    lines.push('_Scan caps: 400 files, depth 8, 1MB per file — counts are static call sites, not runtime traffic._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-io-matrix',
  name: 'IO Matrix',
  category: 'profile',
  description: 'Counts fs/net/syscall-style call sites across the project source and renders the per-file IO matrix with density per 100 lines and explicit scan caps.',
  keywords: ['io', 'fs', 'net', 'syscall', 'matrix', 'counts'],
  features: [
    { id: 'profile-io-matrix:counts', name: 'Call-site counts', description: 'Counts every `.method(` invocation in scanned source files (cap 400 files / 1MB each) plus bare `fetch(` calls, per file.', kind: 'report' },
    { id: 'profile-io-matrix:classify', name: 'Bucket classify', description: 'Classifies each call site into the fs, net, or sys bucket by method-name tables (fs module reads/writes/streams; net/dns/http; child_process/os/process syscall-style names).', kind: 'report' },
    { id: 'profile-io-matrix:top', name: 'Top files', description: 'Ranks files by total IO call sites and lists the top ten with their bucket breakdown.', kind: 'report' },
    { id: 'profile-io-matrix:report', name: 'Matrix report', description: 'Renders the file x (fs|net|sys) matrix with IO density per 100 lines, global totals, and documented scan caps (400 files, depth 8, 1MB/file).', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(ioMatrixSection);
  },
};

export default m;
