import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, CommandSpec, Finding, Module } from '../../types.js';

/** Lockfile filename → package manager, checked in priority order. */
const LOCKFILES: ReadonlyArray<readonly [string, string]> = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/** Canonical frozen install command per manager. */
const INSTALL_CMD: Readonly<Record<string, string>> = {
  npm: 'npm ci',
  pnpm: 'pnpm install --frozen-lockfile',
  yarn: 'yarn install --frozen-lockfile',
  bun: 'bun install --frozen-lockfile',
};

/** CI definition files scanned for install-command mismatches. */
const CI_FILE_RE =
  /(^|\/)(?:\.github\/workflows\/[^/]+\.(?:yml|yaml)|\.gitlab-ci\.yml|\.circleci\/config\.yml|azure-pipelines\.yml)$/;

/** Install families recognized inside CI YAML. */
const CI_INSTALL_RES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bnpm\s+(?:ci|install)\b/, 'npm'],
  [/\bpnpm\s+(?:install|ci)\b/, 'pnpm'],
  [/\byarn\s+(?:install|ci)\b/, 'yarn'],
  [/\bbun\s+(?:install|ci)\b/, 'bun'],
];

function detectManager(paths: readonly string[]): { manager: string; lockfile: string | null } {
  for (const [lockfile, manager] of LOCKFILES) {
    if (paths.includes(lockfile)) return { manager, lockfile };
  }
  return { manager: 'npm', lockfile: null };
}

const analyzer: Analyzer = {
  id: 'adapter-package-managers',
  name: 'Package Manager Adapter',
  description: 'Identifies the package manager from lockfile presence, flags CI install-command mismatches, and reads package.json scripts.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const { manager, lockfile } = detectManager(ctx.files.map((f) => f.path));
    findings.push({
      analyzer: 'adapter-package-managers',
      file: lockfile ?? 'package.json',
      message: lockfile
        ? `lockfile detected: ${lockfile} — package manager is ${manager}`
        : 'no lockfile present (npm assumed) — commit one for reproducible CI installs',
      severity: lockfile ? 'info' : 'warn',
    });
    for (const f of ctx.files) {
      if (!CI_FILE_RE.test(f.path) || !f.text) continue;
      for (const [re, pm] of CI_INSTALL_RES) {
        if (pm === manager) continue;
        const hit = re.exec(f.text);
        if (hit) {
          findings.push({
            analyzer: 'adapter-package-managers',
            file: f.path,
            line: f.text.slice(0, hit.index).split('\n').length,
            message: `CI uses ${pm} install commands ("${hit[0].trim()}") but the lockfile identifies ${manager} — align CI with the detected manager`,
            severity: 'warn',
          });
        }
      }
    }
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    const scripts = pkg && isPlainObject(pkg.scripts) ? Object.keys(pkg.scripts as Record<string, unknown>) : [];
    findings.push({
      analyzer: 'adapter-package-managers',
      file: 'package.json',
      message: scripts.length
        ? `scripts read: ${scripts.length} script(s)${scripts.includes('test') ? ', test present' : ''}${scripts.includes('build') ? ', build present' : ''} — canonical CI install line: ${INSTALL_CMD[manager]}`
        : `no scripts in package.json — canonical CI install line stays ${INSTALL_CMD[manager]}`,
      severity: 'info',
    });
    return findings;
  },
};

const emitPmDoc: CommandSpec = {
  name: 'emit-pm-doc',
  summary: 'Write .ta/pm.md summarizing the detected package manager plus canonical install/test/build lines.',
  description:
    'Detects the manager from lockfile presence (pnpm/yarn/bun/npm), reads package.json scripts, and emits a markdown doc with canonical command lines. Refuses to overwrite an existing .ta/pm.md without --force.',
  usage: 'ta emit-pm-doc [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const out = path.join(root, '.ta', 'pm.md');
    let exists = false;
    try { await fsp.access(out); exists = true; } catch { /* not written yet */ }
    if (exists && !force) {
      ctx.log.error('.ta/pm.md already exists — pass --force to overwrite');
      return 2;
    }
    const pkg = await readJson(path.join(root, 'package.json'));
    const scripts = pkg && isPlainObject(pkg.scripts) ? (pkg.scripts as Record<string, unknown>) : {};
    let manager = 'npm';
    let lockfile: string | null = null;
    for (const [lock, pm] of LOCKFILES) {
      try {
        await fsp.access(path.join(root, lock));
        manager = pm;
        lockfile = lock;
        break;
      } catch { /* lockfile absent */ }
    }
    const lines: string[] = [
      '# Package manager — detected by typescript-anything',
      '',
      `- detected manager: **${manager}**${lockfile ? ` (lockfile: \`${lockfile}\`)` : ' (no lockfile present — npm assumed)'}`,
      `- canonical install: \`${INSTALL_CMD[manager]}\``,
      '',
      '## Canonical script lines',
      '',
    ];
    for (const name of ['test', 'build', 'lint', 'start']) {
      const val = scripts[name];
      lines.push(
        typeof val === 'string'
          ? `- ${name}: \`${manager} run ${name}\` (script: ${JSON.stringify(val)})`
          : `- ${name}: _no script declared_`,
      );
    }
    lines.push('', 'Detected by `ta emit-pm-doc` from lockfile presence in the project root.', '');
    await atomicWrite(out, lines.join('\n'));
    ctx.log.info(`wrote .ta/pm.md (manager: ${manager}${lockfile ? `, lockfile: ${lockfile}` : ''})`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-package-managers',
  name: 'Package Manager Adapter',
  category: 'adapters',
  description: 'Detects the package manager from lockfiles, flags CI install mismatches, and emits a canonical-commands doc for npm/pnpm/yarn/bun projects.',
  keywords: ['package-manager', 'npm', 'pnpm', 'yarn', 'bun', 'lockfile', 'ci'],
  features: [
    { id: 'adapter-package-managers:lockfile-detect', name: 'Lockfile detect', description: 'Recognizes package-lock.json, pnpm-lock.yaml, yarn.lock, and bun.lockb by file presence in the scanned project.', kind: 'detector' },
    { id: 'adapter-package-managers:pm-identify', name: 'PM identify', description: 'Resolves the canonical manager (pnpm/yarn/bun/npm, npm as fallback) with per-manager frozen install commands and audits CI YAML for mismatched install families with line numbers.', kind: 'detector' },
    { id: 'adapter-package-managers:scripts-read', name: 'Scripts read', description: 'Reads package.json scripts and reports which canonical entry points (test/build) exist for the detected manager.', kind: 'analyzer' },
    { id: 'adapter-package-managers:doc-emit', name: 'Doc emit', description: 'ta emit-pm-doc writes .ta/pm.md with the detected manager, lockfile, and canonical install/test/build/lint/start lines; refuses overwrite without --force.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
    ctx.registerCommand(emitPmDoc);
  },
};

export default m;
