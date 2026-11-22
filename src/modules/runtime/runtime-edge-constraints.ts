import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Analyzer, Finding, Module } from '../../types.js';

/**
 * Edge runtimes (browser, workers, serverless edges) have no filesystem, no
 * sockets, no child processes, and often a frozen process.env. This analyzer
 * statically flags the node APIs that make a module unportable there.
 *
 * Specifier tokens are assembled from parts so this module's own source never
 * matches its patterns.
 */
const FS_TOKENS: readonly string[] = [['fs', 'promises'].join('/'), 'fs'];
const NET_TOKENS: readonly string[] = ['net', 'dgram', 'tls', 'dns', 'cluster'];

function specifierRe(bare: string): RegExp {
  const esc = bare.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(
    '(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)[\'"](?:node:)?' + esc + '[\'"]',
    'g',
  );
}

interface Pattern {
  re: RegExp;
  message: string;
}

const PATTERNS: readonly Pattern[] = [
  ...FS_TOKENS.map((tok): Pattern => ({
    re: specifierRe(tok),
    message: `edge-forbidden module '${tok}' — filesystem APIs do not exist on edge runtimes`,
  })),
  ...NET_TOKENS.map((tok): Pattern => ({
    re: specifierRe(tok),
    message: `edge-forbidden module '${tok}' — raw sockets/dns are unavailable on edge runtimes`,
  })),
  {
    re: specifierRe(['child', 'process'].join('_')),
    message: "edge-forbidden module 'child_process' — spawning subprocesses is impossible on edge runtimes",
  },
  {
    // child-process-style call sites even when the import is aliased.
    re: /\b(?:spawnSync|execSync|execFileSync|spawn|exec|execFile|fork)\s*\(/g,
    message: 'child-process style call — subprocess APIs are unavailable on edge runtimes',
  },
  {
    re: /\bprocess\s*\.\s*env(?:\s*\.\s*[A-Za-z_$][\w$]*|\s*\[[^\]]*\])?\s*(?:=[^=]|\|\|=|&&=|\?\?=)/g,
    message: 'process.env write — edge runtimes freeze or omit process.env',
  },
  {
    re: /\brequire\s*\(\s*[^'"\s)]/g,
    message: 'dynamic require(non-literal) — edge runtimes have no CommonJS loader',
  },
];

const CODE_EXTS = new Set(['js', 'mjs', 'cjs', 'ts', 'mts', 'cts', 'tsx', 'jsx']);

function lineOf(text: string, idx: number): number {
  let line = 1;
  for (let i = 0; i < idx && i < text.length; i++) {
    if (text[i] === '\n') line++;
  }
  return line;
}

const edgeAnalyzer: Analyzer = {
  id: 'runtime-edge-constraints',
  name: 'Edge Runtime Constraints',
  description:
    'Statically flags node APIs that edge runtimes forbid: node:fs, net-family imports, child_process usage, process.env writes, and dynamic require.',
  analyze: async (ctx) => {
    const findings: Finding[] = [];
    const codeFiles = ctx.files.filter(
      (f) => CODE_EXTS.has(f.ext) && !f.path.endsWith('.d.ts') && !f.path.startsWith('dist/'),
    );
    for (const file of codeFiles) {
      let text = file.text ?? null;
      if (text === null) {
        try {
          text = await fsp.readFile(path.join(ctx.projectRoot, file.path), 'utf8');
        } catch {
          continue;
        }
      }
      if (text === null || !text) continue;
      for (const { re, message } of PATTERNS) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          findings.push({
            analyzer: 'runtime-edge-constraints',
            file: file.path,
            line: lineOf(text, m.index),
            message,
            severity: 'warn',
          });
          if (m.index === re.lastIndex) re.lastIndex++; // zero-width safety
        }
      }
    }
    return findings;
  },
};

const m: Module = {
  id: 'runtime-edge-constraints',
  name: 'Edge Constraints Analyzer',
  category: 'runtime',
  description:
    'Registers a project analyzer that warns on edge-forbidden node APIs — filesystem, network, child_process, process.env writes, and dynamic require — with file and line findings.',
  keywords: ['edge', 'constraints', 'analyzer', 'forbid', 'static', 'portability'],
  features: [
    {
      id: 'runtime-edge-constraints:fs-forbid',
      name: 'FS forbid',
      description:
        "Flags imports of node:fs / node:fs/promises (and bare 'fs') with a warn finding naming the filesystem dependency.",
      kind: 'analyzer',
    },
    {
      id: 'runtime-edge-constraints:net-forbid',
      name: 'Net forbid',
      description:
        'Flags imports of node:net, node:dgram, node:tls, node:dns, node:cluster — raw sockets and DNS are unavailable on edge runtimes.',
      kind: 'analyzer',
    },
    {
      id: 'runtime-edge-constraints:spawn-forbid',
      name: 'Spawn forbid',
      description:
        "Flags node:child_process imports plus bare spawn/exec/execFile/fork call sites (sync or async) — subprocesses cannot exist on edge.",
      kind: 'analyzer',
    },
    {
      id: 'runtime-edge-constraints:env-write',
      name: 'Env write forbid',
      description:
        'Flags process.env assignments (including |=, &&=, ??= compound forms) since edge runtimes freeze or omit the environment object.',
      kind: 'analyzer',
    },
    {
      id: 'runtime-edge-constraints:dynamic-require',
      name: 'Dynamic require',
      description: 'Flags require(non-literal) calls — edge runtimes have no CommonJS loader and cannot resolve computed specifiers.',
      kind: 'analyzer',
    },
    {
      id: 'runtime-edge-constraints:findings-emit',
      name: 'Findings emit',
      description:
        'All matches are emitted as Finding records (analyzer id, file, line, warn severity) consumed by `ta analyze` and the report pipeline.',
      kind: 'analyzer',
    },
  ],
  register(ctx) {
    ctx.registerAnalyzer(edgeAnalyzer);
  },
};

export default m;
