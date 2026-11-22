import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/**
 * fw-electron-adapter — main/preload/renderer split rules for ported Electron
 * apps: process classification, preload guards (contextBridge exposure,
 * renderer importing electron, nodeIntegration/contextIsolation flags), IPC
 * channel shape (handled vs invoked channels), and packaging entry checks.
 */

const MAIN_HINT_RE = /\b(app\.|BrowserWindow|ipcMain)\b/;
const PRELOAD_HINT_RE = /\b(contextBridge|ipcRenderer)\b/;
const RENDERER_DIR_RE = /(^|\/)(renderer|web|ui)\//;
const MAIN_DIR_RE = /(^|\/)(electron|main)\//;
const PRELOAD_FILE_RE = /(^|\/)preload(?:\.|\/)/;
const MAIN_CHANNEL_RE = /ipcMain\.(?:handle|on)\(\s*['"]([^'"]+)['"]/g;
const RENDERER_CHANNEL_RE = /ipcRenderer\.(?:invoke|send|sendSync|on)\(\s*['"]([^'"]+)['"]/g;

function collect(re: RegExp, text: string): string[] {
  re.lastIndex = 0;
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.add(m[1]);
  return [...out];
}

async function hasElectronDep(root: string): Promise<boolean> {
  try {
    const pkg = JSON.parse(await fsp.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
    const dev = pkg.devDependencies;
    return typeof dev === 'object' && dev !== null && 'electron' in dev;
  } catch {
    return false;
  }
}

const analyzer: Analyzer = {
  id: 'fw-electron-adapter',
  name: 'Electron',
  description: 'Main/preload/renderer split rules, preload guards, IPC channel shape and packaging checks for ported Electron apps.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    if (!(await hasElectronDep(ctx.projectRoot))) return findings;
    const code = ctx.files.filter(
      (f) => ['ts', 'tsx', 'js', 'jsx'].includes(f.ext) && typeof f.text === 'string' && /['"]electron['"]/.test(f.text),
    );
    const mainFiles: string[] = [];
    const preloadFiles: string[] = [];
    const rendererFiles: string[] = [];
    for (const f of code) {
      const text = f.text as string;
      const isRenderer = RENDERER_DIR_RE.test(f.path);
      const isPreload = !isRenderer && (PRELOAD_FILE_RE.test(f.path) || (PRELOAD_HINT_RE.test(text) && !MAIN_HINT_RE.test(text)));
      const isMain = !isRenderer && !isPreload && (MAIN_DIR_RE.test(f.path) || MAIN_HINT_RE.test(text));
      if (isRenderer) rendererFiles.push(f.path);
      else if (isPreload) preloadFiles.push(f.path);
      else if (isMain) mainFiles.push(f.path);
    }
    findings.push({
      analyzer: 'fw-electron-adapter', file: 'package.json', severity: 'info',
      message: `split: ${mainFiles.length} main-process file(s), ${preloadFiles.length} preload file(s), ${rendererFiles.length} renderer file(s) (of ${code.length} electron-referencing file(s))`,
    });
    for (const f of code) {
      const text = f.text as string;
      const isRenderer = rendererFiles.includes(f.path);
      if (isRenderer) {
        findings.push({
          analyzer: 'fw-electron-adapter', file: f.path, severity: 'error',
          message: 'preload guard: renderer imports electron — with contextIsolation the renderer has no node access; route IPC through the preload bridge instead',
        });
      }
      if (preloadFiles.includes(f.path) && !/contextBridge\.exposeInMainWorld\(/.test(text)) {
        findings.push({
          analyzer: 'fw-electron-adapter', file: f.path, severity: 'warn',
          message: 'preload guard: preload runs but never calls contextBridge.exposeInMainWorld — the renderer gets no IPC surface from this file',
        });
      }
      if (mainFiles.includes(f.path) && /(nodeIntegration\s*:\s*true|contextIsolation\s*:\s*false)/.test(text)) {
        findings.push({
          analyzer: 'fw-electron-adapter', file: f.path, severity: 'warn',
          message: 'preload guard: nodeIntegration:true / contextIsolation:false weakens the renderer sandbox — expose a typed bridge via contextBridge instead',
        });
      }
    }
    const handled = new Set<string>();
    const invoked = new Set<string>();
    for (const f of code) {
      const text = f.text as string;
      if (mainFiles.includes(f.path)) collect(MAIN_CHANNEL_RE, text).forEach((c) => handled.add(c));
      if (preloadFiles.includes(f.path) || rendererFiles.includes(f.path)) {
        collect(RENDERER_CHANNEL_RE, text).forEach((c) => invoked.add(c));
      }
    }
    const unhandled = [...invoked].filter((c) => !handled.has(c));
    if (invoked.size > 0) {
      findings.push({
        analyzer: 'fw-electron-adapter', file: 'electron/main.ts', severity: unhandled.length > 0 ? 'warn' : 'info',
        message: `ipc shape: ${handled.size} channel(s) handled in main, ${invoked.size} invoked from preload/renderer${unhandled.length > 0 ? ` — unhandled: ${unhandled.slice(0, 6).join(', ')}` : ' — all channels matched'}`,
      });
    }
    let pkg: Record<string, unknown> | null = null;
    try {
      pkg = JSON.parse(await fsp.readFile(path.join(ctx.projectRoot, 'package.json'), 'utf8')) as Record<string, unknown>;
    } catch {
      pkg = null;
    }
    if (pkg) {
      const mainField = typeof pkg.main === 'string' ? pkg.main : null;
      const entryExists = mainField ? ctx.files.some((f) => f.path === mainField) : false;
      if (!mainField) {
        findings.push({
          analyzer: 'fw-electron-adapter', file: 'package.json', severity: 'error',
          message: 'packaging: package.json has no "main" — Electron cannot find the main-process entry',
        });
      } else if (!entryExists) {
        findings.push({
          analyzer: 'fw-electron-adapter', file: 'package.json', severity: 'warn',
          message: `packaging: main entry "${mainField}" is not present among scanned files — confirm the build emits it before packaging`,
        });
      }
      const dev = pkg.devDependencies;
      const packagers =
        typeof dev === 'object' && dev !== null
          ? Object.keys(dev as Record<string, unknown>).filter((k) => /electron-(builder|packager)|@electron\/forge/.test(k))
          : [];
      findings.push({
        analyzer: 'fw-electron-adapter', file: 'package.json', severity: 'info',
        message: `packaging: packager ${packagers.length > 0 ? packagers.join(', ') : 'none (electron-builder or Forge recommended)'}, main ${mainField ?? 'unset'}`,
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'fw-electron-adapter',
  name: 'Electron',
  category: 'fw',
  description:
    'Classifies main/preload/renderer processes, guards the preload bridge, matches IPC channel shapes between processes, and audits packaging entries.',
  keywords: ['electron', 'preload', 'ipc', 'contextbridge', 'packaging'],
  features: [
    { id: 'fw-electron-adapter:split', name: 'Split', description: 'Classifies electron-referencing files into main/preload/renderer by directory hints and API usage, reporting the process inventory.', kind: 'detector' },
    { id: 'fw-electron-adapter:preload-guard', name: 'Preload guard', description: 'Errors when the renderer imports electron, warns when preload never exposes contextBridge, and flags nodeIntegration/contextIsolation downgrades.', kind: 'analyzer' },
    { id: 'fw-electron-adapter:ipc-shape', name: 'IPC shape', description: 'Extracts ipcMain.handle/on channels and ipcRenderer.invoke/send channels and warns on renderer-invoked channels with no main-side handler.', kind: 'analyzer' },
    { id: 'fw-electron-adapter:packaging', name: 'Packaging', description: 'Checks package.json main exists among scanned files and reports the electron packager (builder/forge) declared in devDependencies.', kind: 'analyzer' },
  ],
  register(ctx) {
    try {
      ctx.registerAnalyzer(analyzer);
    } catch {
      ctx.log.warn('fw-electron-adapter: analyzer registration skipped (registry rejected it)');
    }
  },
};

export default m;
