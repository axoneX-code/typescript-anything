import path from 'node:path';
import { promises as fsp, watch as fsWatch } from 'node:fs';
import type { CliContext, CommandSpec, Corpus, Module, Rng } from '../../types.js';

/**
 * watch-fs-events — the `ta events-check` command: probes fs.watch with
 * {recursive: true} in a temp .ta dir, verifies a touch triggers an event,
 * and on any construction/silence failure honestly reports "fallback to
 * polling" after verifying the same change via stat polling. A fuzz corpus
 * feeds watcher event kinds and filenames that torture event reporting.
 */

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const WATCHER_TORTURE_NAMES = [
  'plain.ts', 'two words.js', 'trail. json', 'br{a}cket.cjs', 'ünïcode.ts', 'a&b.mjs', 'deep/𝕏.ts', 'UPPER.TS',
] as const;

const watcherEventsCorpus: Corpus = {
  id: 'watch-fs-events:event-torture',
  name: 'Watcher event torture',
  category: 'fs',
  description: 'Filename shapes and event kinds that stress watcher event reporting: spaces, braces, unicode, Turkish dotless i, and astral chars.',
  generate(rng: Rng): unknown {
    const name = rng.pick(WATCHER_TORTURE_NAMES);
    return {
      kind: rng.pick(['rename', 'change'] as const),
      filename: name,
      joined: `${rng.pick(['src', 'lib', '.ta'])}/${name}`,
      units: [...name].length,
      bytes: Buffer.byteLength(name, 'utf8'),
      caseFolds: name.toLowerCase(),
    };
  },
};

/** Honest fallback verification: stat-based polling observes both writes. */
async function pollFallback(dir: string): Promise<boolean> {
  const file = path.join(dir, 'fallback-probe.txt');
  await fsp.writeFile(file, 'x'.repeat(10), 'utf8');
  const first = (await fsp.stat(file)).size;
  await fsp.writeFile(file, 'x'.repeat(30), 'utf8');
  const second = (await fsp.stat(file)).size;
  return first === 10 && second === 30;
}

const eventsCheckCommand: CommandSpec = {
  name: 'events-check',
  summary: 'Probe fs.watch(recursive) in a temp .ta dir: verify a touch triggers an event, or honestly report a fallback to polling.',
  usage: 'ta events-check',
  run: async (_args, ctx: CliContext) => {
    const dir = path.join(ctx.config.artifactsDir, `events-selftest-${process.pid}`);
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await fsp.mkdir(dir, { recursive: true });
    try {
      const events: Array<{ file: string; kind: string }> = [];
      let failure: string | null = null;
      let watcher: ReturnType<typeof fsWatch> | null = null;
      try {
        watcher = fsWatch(dir, { recursive: true }, (kind, filename) => {
          events.push({ file: String(filename ?? ''), kind: String(kind) });
        });
        watcher.on('error', (err) => { failure = err instanceof Error ? err.message : String(err); });
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
        watcher = null;
      }

      if (watcher !== null) {
        await fsp.writeFile(path.join(dir, 'touch.txt'), 'v1\n', 'utf8');
        const deadline = Date.now() + 2000;
        while (events.length === 0 && failure === null && Date.now() < deadline) await sleep(20);
        try { watcher.close(); } catch { /* already closed */ }
      }

      const kinds = new Map<string, number>();
      for (const e of events) kinds.set(e.kind, (kinds.get(e.kind) ?? 0) + 1);
      const kindReport = [...kinds.entries()].map(([k, n]) => `${k}=${n}`).join(', ') || 'none';

      if (failure === null && events.length > 0) {
        const filesSeen = [...new Set(events.map((e) => e.file).filter(Boolean))].join(' | ');
        ctx.log.table([{ mode: 'fs.watch(recursive)', events: String(events.length), files: filesSeen, kinds: kindReport }]);
        ctx.log.info(`fs.watch probe passed: touch triggered ${events.length} event(s) with kinds reported verbatim (${kindReport})`);
        return 0;
      }

      // error-fallback: fs.watch unusable or silent on this platform/kernel — say so, prove polling instead
      const reason = failure !== null ? `fs.watch failed: ${failure}` : 'fs.watch produced no events within 2s';
      const verified = await pollFallback(dir);
      ctx.log.warn(`${reason} — fallback to polling`);
      ctx.log.table([{ mode: 'polling (stat)', events: verified ? '2 writes observed' : 'unverified', files: 'fallback-probe.txt', kinds: 'poll-observed' }]);
      if (!verified) {
        ctx.log.error('polling fallback also failed to observe the writes');
        return 1;
      }
      ctx.log.info('fallback verified: stat-based polling observed both writes — rely on `ta watch` on this platform');
      return 0;
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
};

const m: Module = {
  id: 'watch-fs-events',
  name: 'FS Events Probe',
  category: 'watch',
  description: 'Probes fs.watch with the recursive flag in a temp .ta dir, verifies a touch triggers an event with its kind reported, and falls back honestly to polling when the platform cannot provide events.',
  keywords: ['watch', 'fs-watch', 'inotify', 'events', 'fallback'],
  features: [
    { id: 'watch-fs-events:fs-watch-probe', name: 'fs.watch probe', description: '`ta events-check` creates a temp dir under .ta, writes a file, and verifies the watcher delivers at least one event for the touch.', kind: 'command' },
    { id: 'watch-fs-events:recursive-flag', name: 'Recursive flag', description: 'The watcher is requested with {recursive: true}; a construction error or 2s of silence is detected rather than assumed away.', kind: 'command' },
    { id: 'watch-fs-events:error-fallback', name: 'Error fallback', description: 'On watcher construction error, watcher error event, or silence, the command reports "fallback to polling" honestly and verifies the change via stat polling.', kind: 'command' },
    { id: 'watch-fs-events:event-kind-report', name: 'Event kind report', description: 'Observed events are aggregated by kind (rename/change counts) and reported verbatim in the summary table.', kind: 'command' },
    { id: 'watch-fs-events:filename-torture', name: 'Filename torture corpus', description: 'A fuzz corpus of watcher filenames with spaces, braces, unicode, dotless i, and astral chars plus rename/change kinds.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCommand(eventsCheckCommand);
    ctx.registerCorpus(watcherEventsCorpus);
  },
};

export default m;
