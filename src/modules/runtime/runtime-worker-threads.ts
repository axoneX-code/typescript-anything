import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { Worker } from 'node:worker_threads';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { writeJson, nowIso } from '../../util.js';

/**
 * Bootstrap executed inside the worker thread (eval mode, so the target file
 * path travels via workerData). It patches the worker-realm console BEFORE
 * importing the target, turning every log into a structured parentPort
 * message instead of raw process.stdout writes.
 */
const WORKER_BOOTSTRAP = [
  '(async () => {',
  "  const wt = await import('node:worker_threads');",
  "  const util = await import('node:util');",
  '  const { parentPort, workerData } = wt;',
  '  const fmt = (parts) => parts',
  "    .map((p) => (typeof p === 'string' ? p : util.format('%O', p)))",
  "    .join(' ');",
  "  const emit = (type) => (...parts) => parentPort.postMessage({ type, text: fmt(parts) });",
  "  console.log = emit('stdout');",
  '  console.info = console.log;',
  '  console.debug = console.log;',
  "  console.warn = emit('stderr');",
  '  console.error = console.warn;',
  "  parentPort.postMessage({ type: 'start', threadId: wt.threadId, file: workerData.file });",
  '  try {',
  "    const target = (await import('node:url')).pathToFileURL(String(workerData.file)).href;",
  '    await import(target);',
  '  } catch (err) {',
  "    parentPort.postMessage({ type: 'stderr', text: String((err && err.stack) || err) });",
  '    process.exitCode = 1;',
  '  }',
  '})();',
].join('\n');

interface CapturedLine {
  text: string;
  /** Offset in ms from worker start when the line arrived at the parent. */
  at: number;
}

export interface WorkerRunOutcome {
  file: string;
  /** Thread id read from the Worker instance while the thread is alive (it resets to -1 after exit). */
  threadId: number;
  /** Thread id echoed by the in-thread 'start' message — cross-check of threadId. */
  threadIdEcho: number;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: CapturedLine[];
  stderr: CapturedLine[];
}

/** Run one JS file inside a worker thread with a hard timeout terminate. */
export function runInWorker(file: string, timeoutMs: number): Promise<WorkerRunOutcome> {
  return new Promise<WorkerRunOutcome>((resolve) => {
    const started = performance.now();
    const stdout: CapturedLine[] = [];
    const stderr: CapturedLine[] = [];
    let timedOut = false;
    let settled = false;
    const worker = new Worker(WORKER_BOOTSTRAP, { eval: true, workerData: { file } });
    // Worker.threadId resets to -1 once the thread exits — capture it now,
    // while the thread is alive.
    const threadId = worker.threadId;
    let threadIdEcho = -1;
    const timer = setTimeout(() => {
      timedOut = true;
      // terminate() force-exits the thread regardless of pending work.
      void worker.terminate().catch(() => undefined);
    }, timeoutMs);
    worker.on('message', (msg: unknown) => {
      const m = msg as { type?: string; text?: string; threadId?: number };
      const at = Math.round(performance.now() - started);
      if (m?.type === 'stdout' && typeof m.text === 'string') stdout.push({ text: m.text, at });
      else if (m?.type === 'stderr' && typeof m.text === 'string') stderr.push({ text: m.text, at });
      else if (m?.type === 'start' && typeof m.threadId === 'number') threadIdEcho = m.threadId;
    });
    worker.on('error', (err: Error) => {
      stderr.push({ text: String(err.stack ?? err), at: Math.round(performance.now() - started) });
    });
    worker.on('exit', (code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        file,
        threadId,
        threadIdEcho: threadIdEcho >= 0 ? threadIdEcho : threadId,
        // terminate() reports exit code 1; we normalize to null so callers
        // see "killed" + timedOut instead of a misleading exit status.
        exitCode: timedOut ? null : code,
        timedOut,
        durationMs: performance.now() - started,
        stdout,
        stderr,
      });
    });
  });
}

const workerRunCommand: CommandSpec = {
  name: 'worker-run',
  summary: 'Runs a JS file inside a worker_threads Worker with structured stdout capture, timeout termination, and thread id reporting.',
  usage: 'ta worker-run --file <file.js> [--timeout 5000]',
  run: async (args, ctx: CliContext) => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) {
      ctx.log.error('worker-run requires --file <file.js> (plain JS/ESM executed inside a worker thread)');
      return 2;
    }
    const abs = path.resolve(ctx.config.root, file);
    try {
      await fsp.access(abs);
    } catch {
      ctx.log.error(`worker-run: file not found: ${file}`);
      return 2;
    }
    const timeoutMs = Math.max(50, Math.floor(Number(args.flags.timeout) || 5_000));
    const out = await runInWorker(abs, timeoutMs);
    ctx.log.table([
      {
        file,
        threadId: out.threadId,
        exit: out.exitCode === null ? 'killed' : String(out.exitCode),
        timedOut: out.timedOut,
        'duration(ms)': Math.round(out.durationMs),
        stdoutLines: out.stdout.length,
        stderrLines: out.stderr.length,
      },
    ]);
    for (const line of out.stdout) ctx.log.info(`[t${out.threadId} out +${line.at}ms] ${line.text}`);
    for (const line of out.stderr) ctx.log.warn(`[t${out.threadId} err +${line.at}ms] ${line.text}`);
    await writeJson(path.join(ctx.config.artifactsDir, 'worker-run.json'), {
      generatedAt: nowIso(),
      timeoutMs,
      ...out,
      stdout: out.stdout,
      stderr: out.stderr,
    });
    ctx.log.info(
      `worker-run.json written — thread ${out.threadId} ${out.timedOut ? 'was terminated at the timeout' : `exited with code ${out.exitCode}`} after ${Math.round(out.durationMs)}ms`,
    );
    return out.exitCode === 0 ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-worker-threads',
  name: 'Worker Threads Runner',
  category: 'runtime',
  description:
    'Runs a JS file inside a worker_threads Worker with structured stdout capture via parentPort messages, a hard timeout terminate, and thread id reporting.',
  keywords: ['worker', 'worker_threads', 'threads', 'spawn', 'timeout', 'stdout'],
  features: [
    {
      id: 'runtime-worker-threads:worker-spawn',
      name: 'Worker spawn',
      description:
        'Spawns the target inside a real Worker (eval-mode bootstrap that dynamically imports the file via pathToFileURL, carrying the path through workerData).',
      kind: 'command',
    },
    {
      id: 'runtime-worker-threads:structured-capture',
      name: 'Structured capture',
      description:
        'The worker-realm console is patched before the import, so log/info/warn/error arrive at the parent as {type, text} messages with arrival offsets.',
      kind: 'command',
    },
    {
      id: 'runtime-worker-threads:timeout-terminate',
      name: 'Timeout terminate',
      description:
        'A --timeout budget (default 5s) terminates the worker via worker.terminate(); the result reports timedOut true and a normalized null exit code.',
      kind: 'command',
    },
    {
      id: 'runtime-worker-threads:thread-id',
      name: 'Thread id',
      description:
        'The worker\'s threadId is captured from the live Worker instance (it resets to -1 after exit) and cross-checked against the id echoed by the in-thread start message.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(workerRunCommand);
  },
};

export default m;
