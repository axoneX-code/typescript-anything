import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module, RunResult } from '../../types.js';
import { spawnAsync, writeJson, nowIso } from '../../util.js';

/** Default wall-clock budget for each side of the parity run. */
const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Executes a file through the registered 'node' runtime adapter when one is
 * available (so adapter env merges / timeouts apply), falling back to a
 * direct process.execPath spawn with the identical result shape.
 */
async function runUnderNode(ctx: CliContext, file: string, timeoutMs: number): Promise<RunResult> {
  const adapter = ctx.app.plugins.runtimes.find((r) => r.id === 'node');
  if (adapter) return adapter.runFile(file, { timeoutMs });
  return spawnAsync(process.execPath, [file], { timeoutMs });
}

/**
 * Normalizes stdout for comparison: trailing whitespace per line is stripped
 * and trailing blank lines collapse, so platform newline quirks and trailing
 * newlines never fabricate a divergence.
 */
function normalizeStdout(text: string): string {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

interface SideResult {
  exitCode: number | null;
  stdout: string;
  stdoutBytes: number;
  stderrEmpty: boolean;
  timedOut: boolean;
  durationMs: number;
}

const exitParityCommand: CommandSpec = {
  name: 'exit-parity',
  summary: 'Runs the original and ported files under the node runtime and compares exit codes, normalized stdout, and stderr emptiness into a parity verdict.',
  usage: 'ta exit-parity --original <file.js> --ported <file.js> [--timeout 15000]',
  run: async (args, ctx: CliContext) => {
    const original = typeof args.flags.original === 'string' ? String(args.flags.original) : null;
    const ported = typeof args.flags.ported === 'string' ? String(args.flags.ported) : null;
    if (!original || !ported) {
      ctx.log.error('exit-parity requires --original <file> and --ported <file>');
      return 2;
    }
    const absA = path.resolve(ctx.config.root, original);
    const absB = path.resolve(ctx.config.root, ported);
    for (const [label, abs] of [['original', absA], ['ported', absB]] as const) {
      try {
        await fsp.access(abs);
      } catch {
        ctx.log.error(`exit-parity: ${label} file not found: ${label === 'original' ? original : ported}`);
        return 2;
      }
    }
    const timeoutMs = Math.max(500, Math.floor(Number(args.flags.timeout) || DEFAULT_TIMEOUT_MS));
    // Sequential on purpose: side effects (ports, temp files) should not race.
    const ra = await runUnderNode(ctx, absA, timeoutMs);
    const rb = await runUnderNode(ctx, absB, timeoutMs);

    const side = (r: RunResult): SideResult => ({
      exitCode: r.code,
      stdout: normalizeStdout(r.stdout),
      stdoutBytes: Buffer.byteLength(r.stdout, 'utf8'),
      stderrEmpty: r.stderr.trim().length === 0,
      timedOut: r.timedOut,
      durationMs: Math.round(r.durationMs),
    });
    const a = side(ra);
    const b = side(rb);

    const codeParity = a.exitCode === b.exitCode;
    const stdoutParity = a.stdout === b.stdout;
    const stderrParity = a.stderrEmpty === b.stderrEmpty;
    const verdict = codeParity && stdoutParity && stderrParity ? 'parity' : 'divergent';

    ctx.log.table([
      { aspect: 'exit-code', original: String(a.exitCode), ported: String(b.exitCode), verdict: codeParity ? 'match' : 'DIFF' },
      { aspect: 'stdout', original: `${a.stdoutBytes}B`, ported: `${b.stdoutBytes}B`, verdict: stdoutParity ? 'match' : 'DIFF' },
      { aspect: 'stderr-empty', original: String(a.stderrEmpty), ported: String(b.stderrEmpty), verdict: stderrParity ? 'match' : 'DIFF' },
    ]);

    await writeJson(path.join(ctx.config.artifactsDir, 'exit-parity.json'), {
      generatedAt: nowIso(),
      original,
      ported,
      timeoutMs,
      verdict,
      parity: { code: codeParity, stdout: stdoutParity, stderr: stderrParity },
      results: {
        original: { ...a, stdoutPreview: a.stdout.slice(0, 400) },
        ported: { ...b, stdoutPreview: b.stdout.slice(0, 400) },
      },
    });
    ctx.log.info(
      `exit-parity.json written — verdict: ${verdict}${verdict === 'divergent' ? ' (exit ' + String(a.exitCode) + ' vs ' + String(b.exitCode) + ')' : ''}`,
    );
    return verdict === 'parity' ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-exit-parity',
  name: 'Exit Parity',
  category: 'runtime',
  description:
    'Runs the original and ported files under the node runtime adapter and compares exit codes, normalized stdout, and stderr emptiness into a persisted parity verdict.',
  keywords: ['parity', 'exit-code', 'stdout', 'stderr', 'compare', 'verdict'],
  features: [
    {
      id: 'runtime-exit-parity:code-parity',
      name: 'Exit code parity',
      description:
        'Both files run under the registered node adapter (with a direct-spawn fallback) and their exit codes must match exactly, including null/killed cases.',
      kind: 'command',
    },
    {
      id: 'runtime-exit-parity:stdout-parity',
      name: 'Stdout parity',
      description:
        'stdout is normalized (per-line trailing whitespace stripped, trailing blank lines dropped) before byte-accurate comparison so newline quirks never fake a divergence.',
      kind: 'command',
    },
    {
      id: 'runtime-exit-parity:stderr-parity',
      name: 'Stderr emptiness parity',
      description:
        'Each side\'s stderr is reduced to its emptiness — warnings appearing on only one side count as a divergence, noise-free silence on both counts as parity.',
      kind: 'command',
    },
    {
      id: 'runtime-exit-parity:verdict-write',
      name: 'Verdict write',
      description:
        'The combined verdict (parity only when all three aspects match) plus per-side results is written to .ta/exit-parity.json and mirrored in the exit code of the command.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(exitParityCommand);
  },
};

export default m;
