import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso, spawnAsync } from '../../util.js';

/** Documented default floor when package.json declares no engines.node. */
const DEFAULT_NODE_FLOOR = '>=18.17';
/** Probe budget for `bun --version` / `deno --version` (cached per process). */
const DETECT_TIMEOUT_MS = 3_000;

interface Version {
  major: number;
  minor: number;
  patch: number;
}

/** Parses `18`, `18.17`, `18.17.0`, `v18.17.0` (missing parts become 0). */
export function parseVersion(raw: string): Version | null {
  const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw.trim().replace(/^v/i, ''));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) };
}

/** Componentwise a >= b (the only comparator the range parser honors). */
export function gte(a: Version, b: Version): boolean {
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  return a.patch >= b.patch;
}

export interface EngineRange {
  /** Highest `>=X` floor declared in the range, or null when none exists. */
  floor: Version | null;
  /** Comparators this parser deliberately does not support ('<20', '^4', ...). */
  unsupported: string[];
}

/**
 * Minimal semver-range parser for `>=` only, matching the engines contract:
 * a range is space-separated; each `>=X.Y.Z` part raises the floor (the max
 * floor wins); bare versions and any other comparator are reported as
 * unsupported rather than silently mis-evaluated.
 */
export function parseGteRange(range: string): EngineRange {
  const unsupported: string[] = [];
  let floor: Version | null = null;
  for (const part of range.trim().split(/\s+/)) {
    if (!part) continue;
    const gteMatch = /^>=\s*v?(\d+(?:\.\d+){0,2})$/.exec(part);
    if (gteMatch) {
      const v = parseVersion(gteMatch[1]!);
      if (v) {
        floor = floor && gte(floor, v) ? floor : v;
        continue;
      }
    }
    unsupported.push(part);
  }
  return { floor, unsupported };
}

/** Cached `--version` probes so the engines command spawns each binary once. */
const versionProbes = new Map<string, Promise<string | null>>();

function probeVersion(cmd: string): Promise<string | null> {
  let probe = versionProbes.get(cmd);
  if (!probe) {
    probe = spawnAsync(cmd, ['--version'], { timeoutMs: DETECT_TIMEOUT_MS }).then((res) => {
      if (res.code !== 0) return null;
      const m = /\d+(?:\.\d+){1,2}(?:[-+][0-9A-Za-z.-]+)?/.exec(res.stdout.trim());
      return m ? m[0]! : null;
    });
    versionProbes.set(cmd, probe);
  }
  return probe;
}

interface EngineRow {
  runtime: string;
  declared: string | null;
  actual: string;
  verdict: 'compatible' | 'blocked' | 'absent' | 'skipped' | 'unknown';
  note?: string;
}

const enginesCommand: CommandSpec = {
  name: 'engines',
  summary: 'Reads package.json engines fields, compares process.versions.node against the >= floor (default >=18.17), and probes bun/deno versions when declared.',
  usage: 'ta engines',
  run: async (_args, ctx: CliContext) => {
    const pkg = await readJson(path.join(ctx.config.root, 'package.json'));
    const engines = (pkg?.engines ?? {}) as Record<string, unknown>;

    // --- node check: always present, this process is the actual -------------
    const declaredNode = typeof engines.node === 'string' ? engines.node : DEFAULT_NODE_FLOOR;
    const { floor: nodeFloor, unsupported } = parseGteRange(declaredNode);
    const actualNode = parseVersion(process.versions.node);
    const nodeVerdict: EngineRow['verdict'] = !nodeFloor || !actualNode
      ? 'unknown'
      : gte(actualNode, nodeFloor)
        ? 'compatible'
        : 'blocked';
    const rows: EngineRow[] = [{
      runtime: 'node',
      declared: declaredNode,
      actual: process.versions.node,
      verdict: nodeVerdict,
      note: unsupported.length ? `unsupported comparators ignored: ${unsupported.join(' ')}` : undefined,
    }];

    // --- bun / deno: probed only when the engines field declares them ------
    for (const runtime of ['bun', 'deno'] as const) {
      const declared = typeof engines[runtime] === 'string' ? String(engines[runtime]) : null;
      const actual = await probeVersion(runtime);
      if (!declared) {
        rows.push({ runtime, declared: null, actual: actual ?? '(not installed)', verdict: 'skipped', note: 'no engines field — nothing to enforce' });
        continue;
      }
      if (actual === null) {
        rows.push({ runtime, declared, actual: '(not installed)', verdict: 'absent', note: 'runtime declared in engines but not detected on PATH' });
        continue;
      }
      const { floor: want, unsupported: bad } = parseGteRange(declared);
      const have = parseVersion(actual);
      const verdict: EngineRow['verdict'] = !want || !have ? 'unknown' : gte(have, want) ? 'compatible' : 'blocked';
      rows.push({ runtime, declared, actual, verdict, note: bad.length ? `unsupported comparators ignored: ${bad.join(' ')}` : undefined });
    }

    ctx.log.table(rows.map((r) => ({ ...r, note: r.note ?? '-' })));
    const nodeRow = rows[0]!;
    await writeJson(path.join(ctx.config.artifactsDir, 'engines.json'), {
      generatedAt: nowIso(),
      nodeActual: process.versions.node,
      rows,
    });
    if (nodeRow.verdict === 'blocked') {
      ctx.log.error(
        `engines: node ${process.versions.node} violates the declared floor '${declaredNode}' — engines.json written`,
      );
      return 1;
    }
    ctx.log.info(
      `engines.json written — node ${nodeRow.verdict} (floor ${declaredNode}), ${rows.filter((r) => r.verdict === 'blocked').length} blocked runtimes total`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'runtime-version-pin',
  name: 'Runtime Version Pin',
  category: 'runtime',
  description:
    'Enforces package.json engines pins: parses >= ranges with a minimal semver comparator, checks process.versions.node against a >=18.17 floor, and probes bun/deno versions when the engines field declares them.',
  keywords: ['engines', 'semver', 'version', 'pin', 'node', 'bun', 'deno'],
  features: [
    {
      id: 'runtime-version-pin:engines-read',
      name: 'Engines read',
      description:
        'Reads package.json from the project root and extracts the engines object (node/bun/deno fields) without guessing defaults beyond the documented node floor.',
      kind: 'command',
    },
    {
      id: 'runtime-version-pin:semver-gte',
      name: 'Semver >= parser',
      description:
        'A minimal space-separated range parser: every >=X.Y.Z part raises the floor (max wins), and non->= comparators are reported as unsupported instead of mis-evaluated.',
      kind: 'utility',
    },
    {
      id: 'runtime-version-pin:node-check',
      name: 'Node check',
      description:
        'Compares process.versions.node against the declared engines.node floor (default >=18.17) and returns exit code 1 when the current interpreter is blocked.',
      kind: 'command',
    },
    {
      id: 'runtime-version-pin:runtime-versions',
      name: 'Runtime version probes',
      description:
        'When engines declare bun or deno, the command probes `bun --version` / `deno --version` (3s budget, cached per process) and classifies each as compatible/blocked/absent.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(enginesCommand);
  },
};

export default m;
