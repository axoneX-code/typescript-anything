import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { spawnAsync, writeJson, nowIso } from '../../util.js';

/** One structured stderr line: a level, the text, and whether it is a V8 stack frame. */
export interface StderrLine {
  level: 'error' | 'warn' | 'info';
  text: string;
  stack: boolean;
}

const STACK_FRAME_RE = /^\s*at\s+/;
const ERROR_HEADER_RE =
  /^(?:Uncaught\b|UncaughtException|Error\b|TypeError\b|ReferenceError\b|SyntaxError\b|RangeError\b|EvalError\b|AssertionError\b|FATAL\b|FATAL ERROR\b|ERR_[A-Z_]+|[A-Za-z]*(?:Error|Exception)\[)/;
const WARNING_RE = /\bwarn(?:ing)?\b/i;

/**
 * Adapter mixin: turns any spawn result's stderr (node/bun/deno alike) into
 * structured lines. V8 stack frames ("    at fn (/path:1:2)") are detected and
 * classified as errors; warning-ish lines as warn; everything else info.
 */
export function captureStderr(res: { stderr: string }): StderrLine[] {
  const out: StderrLine[] = [];
  for (const raw of res.stderr.split(/\r?\n/)) {
    const text = raw.replace(/\s+$/, '');
    if (!text.trim()) continue;
    const stack = STACK_FRAME_RE.test(raw);
    let level: StderrLine['level'];
    if (stack) level = 'error';
    else if (WARNING_RE.test(text) || /^\(\s*node:\d+\s*\)/.test(text.trim())) level = 'warn';
    else if (ERROR_HEADER_RE.test(text.trim())) level = 'error';
    else level = 'info';
    out.push({ level, text, stack });
  }
  return out;
}

/** Normalized line text for set comparison: collapsed whitespace, trimmed. */
const normLine = (l: StderrLine): string => l.text.replace(/\s+/g, ' ').trim();

function levelCounts(lines: StderrLine[]): { error: number; warn: number; info: number } {
  const c = { error: 0, warn: 0, info: 0 };
  for (const l of lines) c[l.level]++;
  return c;
}

const stderrDiffCommand: CommandSpec = {
  name: 'stderr-diff',
  summary: 'Runs two files under node, captures their stderr as structured lines, and diffs the normalized line-sets.',
  usage: 'ta stderr-diff --a <file.js> --b <file.js> [--timeout 10000]',
  run: async (args, ctx: CliContext) => {
    const a = typeof args.flags.a === 'string' ? String(args.flags.a) : null;
    const b = typeof args.flags.b === 'string' ? String(args.flags.b) : null;
    if (!a || !b) {
      ctx.log.error('stderr-diff requires --a <file> and --b <file> (both run under the current node)');
      return 2;
    }
    const timeoutMs = Math.max(500, Math.floor(Number(args.flags.timeout) || 10_000));
    const [ra, rb] = await Promise.all([
      spawnAsync(process.execPath, [path.resolve(ctx.config.root, a)], { timeoutMs }),
      spawnAsync(process.execPath, [path.resolve(ctx.config.root, b)], { timeoutMs }),
    ]);
    const linesA = captureStderr(ra);
    const linesB = captureStderr(rb);
    const setA = new Set(linesA.map(normLine));
    const setB = new Set(linesB.map(normLine));
    const onlyInA = [...setA].filter((x) => !setB.has(x));
    const onlyInB = [...setB].filter((x) => !setA.has(x));
    const common = [...setA].filter((x) => setB.has(x)).length;

    ctx.log.table([
      {
        side: 'a',
        file: a,
        exit: String(ra.code),
        lines: linesA.length,
        ...levelCounts(linesA),
      },
      {
        side: 'b',
        file: b,
        exit: String(rb.code),
        lines: linesB.length,
        ...levelCounts(linesB),
      },
    ]);
    for (const line of onlyInA.slice(0, 5)) ctx.log.warn(`only in a: ${line.slice(0, 160)}`);
    for (const line of onlyInB.slice(0, 5)) ctx.log.warn(`only in b: ${line.slice(0, 160)}`);

    await writeJson(path.join(ctx.config.artifactsDir, 'stderr-diff.json'), {
      generatedAt: nowIso(),
      a,
      b,
      levels: { a: levelCounts(linesA), b: levelCounts(linesB) },
      setDiff: { onlyInA, onlyInB, common },
    });
    const symmetricDiff = onlyInA.length + onlyInB.length;
    ctx.log.info(
      `stderr-diff.json written — ${common} common lines, ${symmetricDiff} divergent (${onlyInA.length} a-only, ${onlyInB.length} b-only)`,
    );
    return symmetricDiff === 0 ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-stderr-capture',
  name: 'Stderr Capture',
  category: 'runtime',
  description:
    'A stderr mixin for runtime adapters — captureStderr structures raw stderr into leveled lines with V8 stack detection — plus a stderr-diff command comparing two files\u2019 stderr line-sets.',
  keywords: ['stderr', 'capture', 'stack', 'levels', 'diff', 'mixin'],
  features: [
    {
      id: 'runtime-stderr-capture:line-structure',
      name: 'Line structure',
      description:
        'Splits raw stderr into non-empty lines with trailing whitespace stripped, producing {level, text, stack} records any adapter can attach to its RunResult.',
      kind: 'utility',
    },
    {
      id: 'runtime-stderr-capture:stack-detect',
      name: 'Stack detect',
      description:
        'V8 stack frames ("    at fn (file:1:2)") are detected per line and flagged with stack: true so reports can separate traces from prose.',
      kind: 'utility',
    },
    {
      id: 'runtime-stderr-capture:level-classify',
      name: 'Level classify',
      description:
        'Each line is classified error/warn/info: stack frames and error headers (Error, Uncaught, ERR_*) are errors; warning text and node deprecation lines are warn; the rest info.',
      kind: 'utility',
    },
    {
      id: 'runtime-stderr-capture:set-diff',
      name: 'Set diff',
      description:
        'The stderr-diff command runs both files under node, normalizes line texts (whitespace-collapsed), and reports the symmetric difference with per-level counts.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(stderrDiffCommand);
  },
};

export default m;
