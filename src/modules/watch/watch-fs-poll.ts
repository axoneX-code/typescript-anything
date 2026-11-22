import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { appendJsonl, nowIso } from '../../util.js';

/**
 * watch-fs-poll — a dependency-free polling watcher. Every tick re-scans the
 * tree and diffs an mtime+size snapshot; detected changes accumulate into a
 * debounced batch callback. `ta poll-check` runs a 3-tick self-test in a
 * temp dir under .ta, and every `watch:change` bus event is journaled to
 * .ta/watch-events.jsonl.
 */

const IGNORE = new Set(['node_modules', '.git', 'dist', '.ta', 'out', 'build']);

interface FileStat { mtimeMs: number; size: number }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function scanSnapshot(root: string): Promise<Map<string, FileStat>> {
  const out = new Map<string, FileStat>();
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (IGNORE.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!e.isFile()) continue;
      try {
        const st = await fsp.stat(full);
        out.set(path.relative(root, full).replaceAll('\\', '/'), { mtimeMs: st.mtimeMs, size: st.size });
      } catch { /* raced away between readdir and stat */ }
    }
  }
  return out;
}

/** Polling watcher: mtime+size snapshot diff per tick, debounced batch callback. */
export class PollWatcher {
  private snapshot = new Map<string, FileStat>();
  private pending = new Set<string>();
  private lastChange = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;

  constructor(
    private readonly dir: string,
    private readonly intervalMs: number,
    private readonly onChange: (files: string[]) => void | Promise<void>,
    private readonly debounceMs = 150,
  ) {}

  /** One poll pass; returns the files whose mtime/size/presence changed this tick. */
  async tick(): Promise<string[]> {
    const next = await scanSnapshot(this.dir);
    const changed: string[] = [];
    for (const [rel, stat] of next) {
      const prev = this.snapshot.get(rel);
      if (prev === undefined || prev.mtimeMs !== stat.mtimeMs || prev.size !== stat.size) changed.push(rel);
    }
    for (const rel of this.snapshot.keys()) if (!next.has(rel)) changed.push(rel);
    this.snapshot = next;
    if (changed.length > 0) {
      for (const rel of changed) this.pending.add(rel);
      this.lastChange = Date.now();
    }
    await this.flushIfDue();
    return changed;
  }

  private async flushIfDue(): Promise<void> {
    if (this.pending.size === 0) return;
    if (Date.now() - this.lastChange < this.debounceMs) return;
    const batch = [...this.pending];
    this.pending.clear();
    await this.onChange(batch);
  }

  start(): void {
    if (this.timer !== null) return;
    const loop = (): void => {
      if (this.ticking) return;
      this.ticking = true;
      void this.tick().catch(() => undefined).finally(() => { this.ticking = false; });
    };
    this.timer = setInterval(loop, Math.max(10, this.intervalMs));
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer !== null) { clearInterval(this.timer); this.timer = null; }
    if (this.pending.size > 0) {
      const batch = [...this.pending];
      this.pending.clear();
      await this.onChange(batch);
    }
  }
}

const pollCheckCommand: CommandSpec = {
  name: 'poll-check',
  summary: 'Run a 3-tick PollWatcher self-test in a temp dir under .ta: create a file, verify the debounced change batch, stop.',
  usage: 'ta poll-check',
  run: async (_args, ctx: CliContext) => {
    const dir = path.join(ctx.config.artifactsDir, `poll-selftest-${process.pid}`);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await fsp.mkdir(dir, { recursive: true });
    const batches: string[][] = [];
    const failures: string[] = [];
    const w = new PollWatcher(dir, 40, (files) => { batches.push(files); }, 100);
    try {
      await w.tick();                                  // tick 1: baseline snapshot
      await fsp.writeFile(path.join(dir, 'created.txt'), 'v1\n', 'utf8');
      const diff = await w.tick();                     // tick 2: snapshot diff finds the new file
      await sleep(130);                                // debounce window elapses
      await w.tick();                                  // tick 3: quiet pass flushes the batch
      if (!diff.includes('created.txt')) failures.push(`snapshot diff: tick 2 saw [${diff.join(', ')}], expected created.txt`);

      w.start();                                       // poll-loop: interval-driven ticks take over
      await fsp.writeFile(path.join(dir, 'created.txt'), 'v2\n', 'utf8');
      const deadline = Date.now() + 1500;
      while (batches.length < 2 && Date.now() < deadline) await sleep(25);
    } finally {
      await w.stop().catch(() => undefined);
    }
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    const seen = batches.flat();
    if (!seen.includes('created.txt')) failures.push('debounce batch: no batch ever contained created.txt');
    if (batches.length < 2) failures.push(`poll loop: expected at least 2 batches, saw ${batches.length}`);
    ctx.log.table([{ ticks: '3+interval', batches: String(batches.length), changes: String(seen.length), verified: failures.length === 0 ? 'yes' : 'no' }]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info(`poll self-test passed: ${batches.length} debounced batch(es) covering ${seen.length} change(s)`);
    return 0;
  },
};

const m: Module = {
  id: 'watch-fs-poll',
  name: 'FS Poll Watcher',
  category: 'watch',
  description: 'Polling watcher that diffs an mtime+size snapshot per tick into a debounced batch callback, with a 3-tick self-test command and a watch:change event journal.',
  keywords: ['watch', 'poll', 'mtime', 'debounce', 'snapshot'],
  features: [
    { id: 'watch-fs-poll:poll-loop', name: 'Poll loop', description: 'start() runs interval-driven ticks that never overlap; stop() halts the timer and flushes any still-pending batch.', kind: 'utility' },
    { id: 'watch-fs-poll:snapshot-diff', name: 'Snapshot diff', description: 'Each tick compares mtimeMs and size per file plus presence, reporting added, modified, and removed paths.', kind: 'utility' },
    { id: 'watch-fs-poll:debounce-batch', name: 'Debounce batch', description: 'Detected changes accumulate into a set and fire as one batch callback once the tree stays quiet for debounceMs.', kind: 'utility' },
    { id: 'watch-fs-poll:self-test', name: 'Self-test command', description: '`ta poll-check` runs a 3-tick self-test in a temp .ta dir: create a file, verify the change event batch, stop the watcher.', kind: 'command' },
    { id: 'watch-fs-poll:event-journal', name: 'Event journal', description: 'Every watch:change bus event is appended as JSONL to .ta/watch-events.jsonl with timestamp and file list.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCommand(pollCheckCommand);
    ctx.on('watch:change', async (payload) => {
      try {
        const p = (payload ?? {}) as { files?: unknown };
        const files = Array.isArray(p.files) ? p.files.map((f) => String(f)) : [];
        await appendJsonl(path.join(ctx.config.artifactsDir, 'watch-events.jsonl'), { ts: nowIso(), files, count: files.length });
      } catch { /* journaling is best-effort and must never break the pipeline */ }
    });
  },
};

export default m;
