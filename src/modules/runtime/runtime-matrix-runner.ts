import path from 'node:path';
import type { CommandSpec, CliContext, Module, RunResult } from '../../types.js';
import { writeJson, nowIso } from '../../util.js';

interface MatrixRow {
  runtime: string;
  available: boolean;
  skipped: boolean;
  exit: number | null;
  timedOut: boolean;
  durationMs: number | null;
  stdoutBytes: number | null;
  stderrBytes: number | null;
  /** Full stderr (truncated) so `ta classify` can consume it without re-running. */
  stderr: string;
  stdoutPreview: string;
}

const matrixCommand: CommandSpec = {
  name: 'matrix',
  summary: 'Runs a file under every available registered runtime adapter and reports exit / duration / stdout-bytes / stderr-bytes per runtime, writing .ta/matrix.json.',
  usage: 'ta matrix --file <file.js> [--timeout 30000]',
  run: async (args, ctx: CliContext) => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) {
      ctx.log.error('matrix requires --file <file> (the script every runtime should execute)');
      return 2;
    }
    const abs = path.resolve(ctx.config.root, file);
    const timeoutMs = Math.max(500, Math.floor(Number(args.flags.timeout) || 30_000));
    // Defensive self-filter: no runtime adapter may ever carry the matrix id.
    const adapters = ctx.app.plugins.runtimes.filter((r) => r.id !== 'matrix');
    if (adapters.length === 0) {
      ctx.log.error('no runtime adapters registered — enable the runtime modules first');
      return 2;
    }

    const rows: MatrixRow[] = [];
    for (const adapter of adapters) {
      let present = false;
      try {
        present = await adapter.detect();
      } catch {
        present = false;
      }
      if (!present) {
        rows.push({
          runtime: adapter.id,
          available: false,
          skipped: true,
          exit: null,
          timedOut: false,
          durationMs: null,
          stdoutBytes: null,
          stderrBytes: null,
          stderr: '',
          stdoutPreview: '',
        });
        ctx.log.warn(`runtime '${adapter.id}' not available on this machine — skipped`);
        continue;
      }
      let res: RunResult;
      try {
        res = await adapter.runFile(abs, { timeoutMs });
      } catch (err) {
        res = {
          code: null,
          stdout: '',
          stderr: `adapter '${adapter.id}' threw: ${String(err)}`,
          timedOut: false,
          durationMs: 0,
        };
      }
      rows.push({
        runtime: adapter.id,
        available: true,
        skipped: false,
        exit: res.code,
        timedOut: res.timedOut,
        durationMs: Math.round(res.durationMs),
        stdoutBytes: Buffer.byteLength(res.stdout, 'utf8'),
        stderrBytes: Buffer.byteLength(res.stderr, 'utf8'),
        stderr: res.stderr.slice(0, 2_000),
        stdoutPreview: res.stdout.slice(0, 200),
      });
    }

    ctx.log.table(
      rows.map((r) => ({
        runtime: r.runtime,
        exit: r.skipped ? 'absent' : r.exit === null ? (r.timedOut ? 'killed' : 'null') : String(r.exit),
        'duration(ms)': r.durationMs === null ? '-' : String(r.durationMs),
        'stdout(bytes)': r.stdoutBytes === null ? '-' : String(r.stdoutBytes),
        'stderr(bytes)': r.stderrBytes === null ? '-' : String(r.stderrBytes),
      })),
    );

    const ran = rows.filter((r) => !r.skipped);
    const failed = ran.filter((r) => (r.exit ?? 1) !== 0);
    await writeJson(path.join(ctx.config.artifactsDir, 'matrix.json'), {
      generatedAt: nowIso(),
      file,
      timeoutMs,
      runtimesRegistered: adapters.length,
      rows,
    });
    ctx.log.info(
      `matrix.json written — ${ran.length}/${adapters.length} runtimes executed the file, ${failed.length} nonzero, ${rows.length - ran.length} absent`,
    );
    return failed.length === 0 ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-matrix-runner',
  name: 'Runtime Matrix Runner',
  category: 'runtime',
  description:
    'Runs one file under every available registered runtime adapter (node, bun, deno, ...) and reports a per-runtime exit/duration/stdout-bytes/stderr-bytes table persisted to .ta/matrix.json.',
  keywords: ['matrix', 'multi-runtime', 'compare', 'node', 'bun', 'deno', 'table'],
  features: [
    {
      id: 'runtime-matrix-runner:multi-runtime',
      name: 'Multi-runtime execution',
      description:
        'Iterates every adapter in ctx.app.plugins.runtimes (self-id filtered), detect()s availability first, and runFile()s the target with a shared --timeout budget.',
      kind: 'command',
    },
    {
      id: 'runtime-matrix-runner:table-report',
      name: 'Table report',
      description:
        'Prints one row per runtime: exit (absent/killed/null/code), duration in ms, stdout bytes, and stderr bytes measured with Buffer.byteLength.',
      kind: 'command',
    },
    {
      id: 'runtime-matrix-runner:matrix-json',
      name: 'Matrix JSON',
      description:
        'Persists the full result set (exit codes, timings, byte counts, stderr text, stdout preview) to .ta/matrix.json for downstream classify/report steps.',
      kind: 'command',
    },
    {
      id: 'runtime-matrix-runner:absent-skip',
      name: 'Absent skip',
      description:
        'Adapters whose detect() returns false (or throws) become skipped rows instead of failures — a missing bun/deno never breaks the matrix run.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(matrixCommand);
  },
};

export default m;
