import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, writeJson, nowIso } from '../../util.js';

/** The crash classes this classifier can name. */
export type CrashClass =
  | 'segfault'
  | 'oom'
  | 'timeout'
  | 'uncaught'
  | 'syntax'
  | 'module'
  | 'ok'
  | 'unknown';

/**
 * stderr pattern map, ordered most-specific-first. A signal death with no
 * text falls through to the exit-code map below.
 */
const STDERR_PATTERNS: ReadonlyArray<{ cls: CrashClass; label: string; re: RegExp }> = [
  { cls: 'segfault', label: 'SIGSEGV text', re: /SIGSEGV|SEGV|[Ss]egmentation fault|bus error/i },
  { cls: 'oom', label: 'OOM text', re: /heap out of memory|JavaScript heap|out of memory|\bOOM\b|\bKilled\b|allocation failed/i },
  { cls: 'timeout', label: 'timeout text', re: /timed?\s*out|ETIMEDOUT|Script execution timed out|SIGTERM/i },
  { cls: 'syntax', label: 'SyntaxError text', re: /SyntaxError|Unexpected (?:token|identifier|end of input)|Invalid or unexpected token/i },
  { cls: 'module', label: 'MODULE_NOT_FOUND text', re: /MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|Cannot find module/i },
  { cls: 'uncaught', label: 'Uncaught text', re: /Uncaught|UNHANDLED|unhandled rejection|FATAL ERROR|fatal error/i },
];

/**
 * Exit-code map for signal deaths (128 + signum) and other hard codes where
 * stderr is silent. 0 is ok; unmapped nonzero codes defer to patterns.
 */
const EXIT_CODE_MAP: Readonly<Record<number, CrashClass>> = {
  11: 'segfault', // raw SIGSEGV
  139: 'segfault', // 128 + SIGSEGV
  137: 'oom', // 128 + SIGKILL — the Linux OOM killer
  143: 'timeout', // 128 + SIGTERM
};

export interface CrashVerdict {
  source: string;
  class: CrashClass;
  exitCode: number | null;
  timedOut: boolean;
  matched: string | null;
  evidence: string;
}

/** Classify one run from its exit code, stderr text, and timedOut flag. */
export function classifyCrash(
  code: number | null,
  stderr: string,
  timedOut = false,
  source = 'run',
): CrashVerdict {
  const evidence = stderr.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? '';
  if (timedOut) {
    return { source, class: 'timeout', exitCode: code, timedOut, matched: 'timeout-guard kill', evidence };
  }
  if (code === 0) {
    return { source, class: 'ok', exitCode: code, timedOut, matched: null, evidence };
  }
  for (const { cls, label, re } of STDERR_PATTERNS) {
    if (re.test(stderr)) {
      return { source, class: cls, exitCode: code, timedOut, matched: label, evidence };
    }
  }
  if (code !== null && EXIT_CODE_MAP[code]) {
    return { source, class: EXIT_CODE_MAP[code]!, exitCode: code, timedOut, matched: `exit code ${code}`, evidence };
  }
  return { source, class: 'unknown', exitCode: code, timedOut, matched: null, evidence };
}

const classifyCommand: CommandSpec = {
  name: 'classify',
  summary: 'Classifies exit codes and stderr patterns into crash classes (segfault/oom/timeout/uncaught/syntax/module/ok) from a stderr file or .ta/matrix.json.',
  usage: 'ta classify [--stderr-file <path> --code 11] | (reads .ta/matrix.json)',
  run: async (args, ctx: CliContext) => {
    const stderrFile = typeof args.flags['stderr-file'] === 'string' ? String(args.flags['stderr-file']) : null;
    const inputs: Array<{ source: string; code: number | null; stderr: string; timedOut: boolean }> = [];

    if (stderrFile) {
      const abs = path.resolve(ctx.config.root, stderrFile);
      let text: string;
      try {
        text = await fsp.readFile(abs, 'utf8');
      } catch {
        ctx.log.error(`classify: cannot read --stderr-file ${stderrFile}`);
        return 2;
      }
      const codeFlag = args.flags.code;
      const code =
        typeof codeFlag === 'string' && /^-?\d+$/.test(codeFlag)
          ? Number.parseInt(codeFlag, 10)
          : codeFlag === true
            ? 1
            : null;
      inputs.push({
        source: path.basename(stderrFile),
        code,
        stderr: text,
        timedOut: args.flags['timed-out'] === true,
      });
    } else {
      const matrix = await readJson(path.join(ctx.config.artifactsDir, 'matrix.json'));
      const mrows = (matrix?.rows ?? []) as Array<Record<string, unknown>>;
      if (!Array.isArray(mrows) || mrows.length === 0) {
        ctx.log.error('classify: pass --stderr-file <path> (with --code/--timed-out) or run `ta matrix` first so .ta/matrix.json exists');
        return 2;
      }
      for (const r of mrows) {
        if (r?.skipped === true) continue; // absent runtimes carry no evidence
        inputs.push({
          source: String(r.runtime ?? 'runtime'),
          code: typeof r.exit === 'number' ? r.exit : null,
          stderr: typeof r.stderr === 'string' ? r.stderr : '',
          timedOut: r.timedOut === true,
        });
      }
    }

    const verdicts = inputs.map((i) => classifyCrash(i.code, i.stderr, i.timedOut, i.source));
    ctx.log.table(
      verdicts.map((v) => ({
        source: v.source,
        class: v.class,
        exit: v.exitCode === null ? 'null' : String(v.exitCode),
        timedOut: v.timedOut,
        matched: v.matched ?? '-',
        evidence: v.evidence.slice(0, 60),
      })),
    );

    const counts: Record<string, number> = {};
    for (const v of verdicts) counts[v.class] = (counts[v.class] ?? 0) + 1;
    await writeJson(path.join(ctx.config.artifactsDir, 'classify.json'), {
      generatedAt: nowIso(),
      rows: verdicts,
      counts,
    });
    const crashed = verdicts.filter((v) => v.class !== 'ok');
    ctx.log.info(
      `classify.json written — ${Object.entries(counts).map(([k, n]) => `${k}:${n}`).join(' ') || 'no runs'} (${crashed.length} non-ok)`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'runtime-crash-classifier',
  name: 'Runtime Crash Classifier',
  category: 'runtime',
  description:
    'Classifies run outcomes into crash classes — segfault, oom, timeout, uncaught, syntax, module, ok — from exit codes and stderr pattern/exit-code maps, reading a stderr file or .ta/matrix.json.',
  keywords: ['crash', 'classify', 'segfault', 'oom', 'timeout', 'exit-code', 'stderr'],
  features: [
    {
      id: 'runtime-crash-classifier:crash-classes',
      name: 'Crash classes',
      description:
        'classifyCrash() names seven classes plus an honest unknown fallback, taking exit code, stderr text, and the timedOut flag as inputs.',
      kind: 'utility',
    },
    {
      id: 'runtime-crash-classifier:pattern-map',
      name: 'Pattern map',
      description:
        'An ordered stderr regex table: SIGSEGV text, heap/OOM/Killed text, timeout text, SyntaxError, MODULE_NOT_FOUND, and Uncaught/unhandled patterns.',
      kind: 'utility',
    },
    {
      id: 'runtime-crash-classifier:exitcode-map',
      name: 'Exit-code map',
      description:
        'Signal-death exit codes map without stderr: 11/139 to segfault, 137 (SIGKILL/OOM killer) to oom, 143 (SIGTERM) to timeout; code 0 is ok.',
      kind: 'utility',
    },
    {
      id: 'runtime-crash-classifier:classify-json',
      name: 'Classify JSON',
      description:
        'The classify command emits per-run verdicts plus per-class counts to .ta/classify.json for reports and CI annotations.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(classifyCommand);
  },
};

export default m;
