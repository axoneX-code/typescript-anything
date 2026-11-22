import path from 'node:path';
import { isPlainObject, readJson } from '../../util.js';
import type { Analyzer, AnalyzeContext, Finding, Module } from '../../types.js';

/** Maximum directory depth for member package counting (depth ≤ 3). */
const MAX_DEPTH = 3;
const WS_MEMBER_RE = /^\s*-\s+["']?([^"'\s#]+)["']?\s*$/;

const analyzer: Analyzer = {
  id: 'adapter-workspaces',
  name: 'Workspace Adapter',
  description: 'Detects monorepo workspaces (package.json workspaces or pnpm-workspace.yaml), lists globs, counts member packages, and audits nesting depth.',
  async analyze(ctx: AnalyzeContext): Promise<Finding[]> {
    const findings: Finding[] = [];
    const pkg = await readJson(path.join(ctx.projectRoot, 'package.json'));
    let globs: string[] = [];
    let source = '';
    const ws = pkg?.workspaces;
    if (Array.isArray(ws)) {
      globs = ws.filter((g): g is string => typeof g === 'string');
      source = 'package.json workspaces';
    } else if (isPlainObject(ws) && Array.isArray(ws.packages)) {
      globs = ws.packages.filter((g): g is string => typeof g === 'string');
      source = 'package.json workspaces.packages';
    }
    const pnpmWs = ctx.files.find((f) => f.path === 'pnpm-workspace.yaml');
    if (pnpmWs?.text) {
      const pnpmGlobs = pnpmWs.text
        .split('\n')
        .map((line) => WS_MEMBER_RE.exec(line)?.[1])
        .filter((g): g is string => g !== undefined);
      if (pnpmGlobs.length > 0) {
        if (globs.length === 0) {
          globs = pnpmGlobs;
          source = 'pnpm-workspace.yaml';
        } else {
          source += ' + pnpm-workspace.yaml';
        }
      }
    }
    const nested = ctx.files.filter((f) => f.path !== 'package.json' && f.path.endsWith('/package.json'));
    const members = nested.filter((f) => f.path.split('/').length - 1 <= MAX_DEPTH);
    const deeper = nested.filter((f) => f.path.split('/').length - 1 > MAX_DEPTH);

    if (globs.length > 0) {
      findings.push({
        analyzer: 'adapter-workspaces',
        file: source.startsWith('pnpm') ? 'pnpm-workspace.yaml' : 'package.json',
        message: `workspace detected via ${source}`,
        severity: 'info',
      });
      findings.push({
        analyzer: 'adapter-workspaces',
        file: source.startsWith('pnpm') ? 'pnpm-workspace.yaml' : 'package.json',
        message: `workspace globs: ${globs.join(', ')}`,
        severity: 'info',
      });
    } else if (nested.length > 0) {
      findings.push({
        analyzer: 'adapter-workspaces',
        file: 'package.json',
        message: `${nested.length} nested package.json found but no workspaces field or pnpm-workspace.yaml — declare one to enable the monorepo toolchain`,
        severity: 'info',
      });
    }
    if (nested.length > 0) {
      const memberList = members.slice(0, 10).map((f) => f.path.replace(/\/package\.json$/, '')).join(', ');
      findings.push({
        analyzer: 'adapter-workspaces',
        file: 'package.json',
        message: `member count: ${members.length} member package(s) within depth ≤ ${MAX_DEPTH}${memberList ? ` (${memberList}${members.length > 10 ? ', …' : ''})` : ''}`,
        severity: 'info',
      });
    }
    if (deeper.length > 0) {
      findings.push({
        analyzer: 'adapter-workspaces',
        file: 'package.json',
        message: `nesting audit: ${deeper.length} nested package.json deeper than depth ${MAX_DEPTH} not counted as members (${deeper.slice(0, 5).map((f) => f.path).join(', ')}${deeper.length > 5 ? ', …' : ''})`,
        severity: 'warn',
      });
    }
    return findings;
  },
};

const m: Module = {
  id: 'adapter-workspaces',
  name: 'Workspace Adapter',
  category: 'adapters',
  description: 'Detects workspaces (package.json field or pnpm-workspace.yaml), lists globs, counts member packages at depth ≤ 3, and audits deeper nesting.',
  keywords: ['workspaces', 'monorepo', 'pnpm-workspace', 'members'],
  features: [
    { id: 'adapter-workspaces:workspace-detect', name: 'Workspace detect', description: 'Recognizes package.json workspaces (array or {packages}) and pnpm-workspace.yaml package entries, and flags nested packages with no declaration.', kind: 'detector' },
    { id: 'adapter-workspaces:glob-list', name: 'Glob list', description: 'Extracts and lists every workspace glob from whichever manifest declared it (both manifests are merged when both exist).', kind: 'analyzer' },
    { id: 'adapter-workspaces:member-count', name: 'Member count', description: 'Counts nested package.json files within depth ≤ 3 directories and lists the member directories in the finding.', kind: 'analyzer' },
    { id: 'adapter-workspaces:nesting-audit', name: 'Nesting audit', description: 'Reports nested package.json files deeper than depth 3 as a warn finding — members outside the audit depth are easy to miss.', kind: 'analyzer' },
  ],
  register(ctx) {
    ctx.registerAnalyzer(analyzer);
  },
};

export default m;
