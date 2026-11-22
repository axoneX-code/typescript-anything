import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ModuleContext, ResolvedConfig } from '../../types.js';

type QueueMicrotaskFn = (cb: () => void) => void;

/** Await several macrotask turns so pending microtasks/promises settle before handles are counted. */
export async function drainMicrotasks(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/** Number of active libuv handles, or null when the Node internal is unavailable. */
export function activeHandleCount(): number | null {
  const p = process as NodeJS.Process & { _getActiveHandles?: () => unknown[] };
  return typeof p._getActiveHandles === 'function' ? p._getActiveHandles().length : null;
}

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

interface LifetimeState {
  baseline: number | null;
  scheduled: number;
  patched: boolean;
  origQueueMicrotask: QueueMicrotaskFn | null;
}

const m: Module = {
  id: 'record-async-lifetimes',
  name: 'Async Lifetimes',
  category: 'record',
  description: 'Drains the microtask queue around recording, counts pending libuv handles against a pre-record baseline, tracks scheduled microtasks, and reports leaked handles to .ta/handle-leaks.json.',
  keywords: ['microtask', 'handles', 'leak', 'setImmediate', 'lifetimes'],
  features: [
    { id: 'record-async-lifetimes:microtask-drain', name: 'Microtask drain', description: 'drainMicrotasks() awaits several setImmediate turns at record:before and record:after so queued microtask chains settle before counting.', kind: 'utility' },
    { id: 'record-async-lifetimes:handle-count', name: 'Handle count', description: 'Reads process._getActiveHandles().length as the pending-handle baseline and the final count (null-safe when the internal is missing).', kind: 'utility' },
    { id: 'record-async-lifetimes:queue-microtask-hooks', name: 'queueMicrotask hooks', description: 'Wraps the global queueMicrotask for the duration of the recording run to count scheduled microtasks, restoring the original on record:after / app:exit.', kind: 'hook' },
    { id: 'record-async-lifetimes:leak-report', name: 'Leak report', description: 'Writes .ta/handle-leaks.json with baseline vs final handles, leaked delta and a leak-suspected verdict, and warns when handles were retained.', kind: 'hook' },
  ],
  register(ctx: ModuleContext) {
    const state: LifetimeState = { baseline: null, scheduled: 0, patched: false, origQueueMicrotask: null };

    const patchQueueMicrotask = (): void => {
      if (state.patched) return;
      const g = globalThis as Record<string, unknown>;
      const orig = g['queueMicrotask'];
      if (typeof orig !== 'function') return;
      const origFn = orig as QueueMicrotaskFn;
      state.origQueueMicrotask = origFn;
      g['queueMicrotask'] = (cb: () => void): void => {
        state.scheduled++;
        origFn(cb);
      };
      state.patched = true;
    };

    const restoreQueueMicrotask = (): void => {
      if (!state.patched || !state.origQueueMicrotask) return;
      (globalThis as Record<string, unknown>)['queueMicrotask'] = state.origQueueMicrotask;
      state.patched = false;
    };

    ctx.on('record:before', async () => {
      try {
        await drainMicrotasks();
        state.baseline = activeHandleCount();
        state.scheduled = 0;
        patchQueueMicrotask();
      } catch (err) {
        ctx.log.warn(`record-async-lifetimes: baseline failed: ${String(err)}`);
      }
    });

    ctx.on('record:after', async () => {
      try {
        await drainMicrotasks();
        const final = activeHandleCount();
        restoreQueueMicrotask();
        const baseline = state.baseline;
        const leaked = baseline !== null && final !== null ? final - baseline : null;
        const report = {
          generatedAt: new Date().toISOString(),
          baselineHandles: baseline,
          finalHandles: final,
          leakedHandles: leaked,
          microtasksScheduled: state.scheduled,
          verdict: leaked === null ? 'unavailable' : leaked > 0 ? 'leak-suspected' : 'clean',
        };
        const file = artifactFile(ctx.config, 'handle-leaks.json');
        await fsp.mkdir(path.dirname(file), { recursive: true });
        await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
        if (leaked !== null && leaked > 0) {
          ctx.log.warn(`record-async-lifetimes: ${leaked} handles leaked during recording (see handle-leaks.json)`);
        }
        state.baseline = null;
      } catch (err) {
        ctx.log.warn(`record-async-lifetimes: audit failed: ${String(err)}`);
      }
    });

    ctx.on('app:exit', () => restoreQueueMicrotask());
  },
};

export default m;
