import { spawn } from 'node:child_process';
import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { writeJson, nowIso } from '../../util.js';

/** Default stdout volume (bytes) that trips the backpressure pause. */
const DEFAULT_PAUSE_THRESHOLD_BYTES = 1_048_576; // 1 MiB
/** Default wall-clock budget per file. */
const DEFAULT_TIMEOUT_MS = 10_000;
/** How long the "consumer" stays busy while the stream is paused. */
const PAUSE_HOLD_MS = 10;

export interface ChunkStats {
  file: string;
  /** 'data' chunks the stdout stream emitted. */
  chunks: number;
  /** Total stdout bytes across all chunks. */
  bytes: number;
  /** Backpressure pauses (one per 1 MiB boundary). */
  pauses: number;
  /** Largest single chunk observed (bytes). */
  maxChunkBytes: number;
  durationMs: number;
  exitCode: number | null;
  timedOut: boolean;
}

export interface StreamChunksOpts {
  timeoutMs?: number;
  /** Cumulative byte count that trips a pause; defaults to 1 MiB. */
  pauseThresholdBytes?: number;
}

/**
 * Spawns each file with stdio pipes and counts stdout chunks, implementing
 * backpressure with a paused flag: the moment cumulative stdout crosses a
 * 1 MiB boundary the stream is paused, and a short consumer hold resumes it.
 * stderr is drained unbuffered so it never inflates memory.
 */
export async function streamChunks(files: string[], opts: StreamChunksOpts = {}): Promise<ChunkStats[]> {
  const out: ChunkStats[] = [];
  for (const file of files) out.push(await streamOne(file, opts));
  return out;
}

function streamOne(file: string, opts: StreamChunksOpts): Promise<ChunkStats> {
  return new Promise<ChunkStats>((resolve) => {
    const started = performance.now();
    const threshold = Math.max(64 * 1024, Math.floor(opts.pauseThresholdBytes ?? DEFAULT_PAUSE_THRESHOLD_BYTES));
    const timeoutMs = Math.max(100, Math.floor(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
    let chunks = 0;
    let bytes = 0;
    let pauses = 0;
    let maxChunkBytes = 0;
    let paused = false;
    let timedOut = false;
    let settled = false;
    /** Next cumulative-byte boundary that should trip a pause. */
    let nextBoundary = threshold;

    const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* already gone */ }
    }, timeoutMs);

    child.stdout?.on('data', (buf: Buffer) => {
      chunks++;
      const n = buf.length;
      bytes += n;
      if (n > maxChunkBytes) maxChunkBytes = n;
      if (bytes >= nextBoundary && !paused) {
        // Backpressure: the consumer is behind past the boundary — stop the
        // flow, then resume it after a short hold.
        paused = true;
        pauses++;
        child.stdout?.pause();
        setTimeout(() => {
          paused = false;
          child.stdout?.resume();
        }, PAUSE_HOLD_MS);
        nextBoundary += threshold;
      }
    });
    child.stderr?.resume(); // drain without buffering

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        file,
        chunks,
        bytes,
        pauses,
        maxChunkBytes,
        durationMs: performance.now() - started,
        exitCode: code,
        timedOut,
      });
    };
    // Resume a paused stream on exit so pending bytes flush and 'close' fires.
    child.on('exit', () => {
      if (paused) child.stdout?.resume();
    });
    child.on('close', (code: number | null) => finish(code));
    child.on('error', () => finish(null));
  });
}

const stdoutCountCommand: CommandSpec = {
  name: 'stdout-count',
  summary: 'Reports stdout chunk counts, byte totals, and backpressure pauses for one or more files run under node.',
  usage: 'ta stdout-count --file <file.js> [more.js ...] [--timeout 10000]',
  run: async (args, ctx: CliContext) => {
    const flagged = typeof args.flags.file === 'string' ? String(args.flags.file) : null;
    const files = [flagged, ...args.positionals].filter((f): f is string => typeof f === 'string' && f.length > 0);
    if (files.length === 0) {
      ctx.log.error('stdout-count requires --file <file.js> (extra files can follow as positionals)');
      return 2;
    }
    const abs = files.map((f) => path.resolve(ctx.config.root, f));
    // Pre-check paths so a typo reports a clean usage error, not a node crash.
    for (const a of abs) {
      try { await fsp.access(a); } catch { ctx.log.error(`stdout-count: file not found: ${a}`); return 2; }
    }
    const timeoutMs = Math.max(100, Math.floor(Number(args.flags.timeout) || DEFAULT_TIMEOUT_MS));
    const stats = await streamChunks(abs, { timeoutMs });
    ctx.log.table(
      stats.map((s) => ({
        file: s.file,
        chunks: s.chunks,
        bytes: s.bytes,
        pauses: s.pauses,
        'maxChunk(B)': s.maxChunkBytes,
        'duration(ms)': Math.round(s.durationMs),
        exit: s.exitCode === null ? 'killed' : String(s.exitCode),
      })),
    );
    const bad = stats.filter((s) => s.timedOut || (s.exitCode ?? 1) !== 0);
    await writeJson(path.join(ctx.config.artifactsDir, 'stdout-count.json'), {
      generatedAt: nowIso(),
      timeoutMs,
      pauseThresholdBytes: DEFAULT_PAUSE_THRESHOLD_BYTES,
      stats,
    });
    const totalBytes = stats.reduce((acc, s) => acc + s.bytes, 0);
    const totalChunks = stats.reduce((acc, s) => acc + s.chunks, 0);
    ctx.log.info(
      `stdout-count.json written — ${totalChunks} chunks / ${totalBytes} bytes across ${stats.length} file(s), ${stats.reduce((acc, s) => acc + s.pauses, 0)} backpressure pauses`,
    );
    return bad.length === 0 ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-stdout-stream',
  name: 'Stdout Stream Counter',
  category: 'runtime',
  description:
    'Spawns files with piped stdout and counts chunks and bytes with real backpressure (pause/resume at each 1 MiB boundary), reporting through the stdout-count command.',
  keywords: ['stdout', 'stream', 'chunks', 'backpressure', 'pause', 'resume'],
  features: [
    {
      id: 'runtime-stdout-stream:chunk-count',
      name: 'Chunk count',
      description:
        'Counts every stdout data chunk the kernel hands the stream, plus the largest single chunk — the granularity the OS/Pipe actually delivers.',
      kind: 'utility',
    },
    {
      id: 'runtime-stdout-stream:backpressure-pause',
      name: 'Backpressure pause',
      description:
        'When cumulative stdout crosses each 1 MiB boundary, the stream is paused while a slow-consumer hold runs; each pause is counted.',
      kind: 'utility',
    },
    {
      id: 'runtime-stdout-stream:resume-flow',
      name: 'Resume flow',
      description:
        'After the 10ms hold (or on child exit), stdout.resume() restarts the flow so the remainder of the output still lands in the totals.',
      kind: 'utility',
    },
    {
      id: 'runtime-stdout-stream:byte-total',
      name: 'Byte total',
      description:
        'Sums chunk buffer lengths into an exact byte total (Buffer.length, not utf8 re-encoding) persisted with per-file stats to .ta/stdout-count.json.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(stdoutCountCommand);
  },
};

export default m;
