import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext } from '../types.js';
import { sha256Hex } from '../util.js';

export const watchCommand: CommandSpec = {
  name: 'watch',
  summary: 'Watch sources; on change re-verify (diff) with an incremental content cache.',
  usage: 'ta watch [--entry <dir>] [--interval ms] [--debounce ms]',
  run: async (args, ctx: CliContext) => {
    const root = typeof args.flags.entry === 'string' ? path.resolve(ctx.config.root, String(args.flags.entry)) : ctx.config.entry;
    const interval = Number(args.flags.interval ?? 750) || 750;
    const debounce = Number(args.flags.debounce ?? 400) || 400;

    ctx.log.info(`watching ${root} (interval ${interval}ms, debounce ${debounce}ms) — Ctrl-C to stop`);
    const hashes = new Map<string, string>();
    let lastChange = 0;
    let pending = new Set<string>();
    let changes = 0;
    let running = false;
    let stopped = false;
    process.on('SIGINT', () => {
      stopped = true;
      ctx.log.info(`\nwatch stopped after ${changes} changes`);
      process.exit(0);
    });

    // initial snapshot
    await snapshot(root, hashes, () => undefined);

    const tick = async (): Promise<void> => {
      if (running || stopped) return;
      running = true;
      try {
        const changed: string[] = [];
        await snapshot(root, hashes, (file, kind) => { if (kind !== 'gone') changed.push(`${file} (${kind})`); });
        if (changed.length) {
          pending = new Set([...pending, ...changed]);
          lastChange = Date.now();
        }
        if (pending.size && Date.now() - lastChange >= debounce) {
          const batch = [...pending];
          pending = new Set();
          changes += batch.length;
          ctx.log.info(`change #${changes}: ${batch.slice(0, 5).join(', ')}${batch.length > 5 ? ` (+${batch.length - 5} more)` : ''}`);
          await ctx.app.bus.emit('watch:change', { files: batch });
          await rerun(ctx);
        }
      } finally {
        running = false;
      }
    };

    for (;;) {
      await sleep(interval);
      await tick();
      if (stopped) return 0;
    }
  },
};

async function snapshot(root: string, hashes: Map<string, string>, onChange: (file: string, kind: string) => void): Promise<void> {
  const stack = [root];
  const current = new Set<string>();
  while (stack.length) {
    const dir = stack.pop()!;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.git' || e.name === '.ta' || e.name === 'dist') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { stack.push(full); continue; }
      if (!/\.(js|ts|mjs|cjs|json)$/.test(e.name)) continue;
      const rel = path.relative(root, full).replaceAll('\\', '/');
      current.add(rel);
      let hash: string;
      try { hash = sha256Hex(await fsp.readFile(full)); } catch { continue; }
      const prev = hashes.get(rel);
      if (prev === undefined) { hashes.set(rel, hash); onChange(rel, 'added'); }
      else if (prev !== hash) { hashes.set(rel, hash); onChange(rel, 'modified'); }
    }
  }
  for (const rel of [...hashes.keys()]) {
    if (!current.has(rel)) {
      hashes.delete(rel);
      onChange(rel, 'gone');
    }
  }
}

async function rerun(ctx: CliContext): Promise<void> {
  const { readdir } = await import('node:fs/promises');
  const hasCases = await readdir(ctx.config.artifactsDir).then((f) => f.includes('cases.jsonl')).catch(() => false);
  if (hasCases) {
    // incremental verification path: replay + diff only if a ported entry was recorded
    const { readJson } = await import('../util.js');
    const summary = await readJson(path.join(ctx.config.artifactsDir, 'replay-summary.json'));
    if (summary) {
      ctx.log.info('re-running diff on changed sources…');
      const { diffCommand } = await import('./diff.js');
      const code = await diffCommand.run({ positionals: [], flags: {}, raw: [] }, ctx);
      ctx.log.info(code === 0 ? 'still at parity' : 'DIVERGENCE — check diff.json');
      return;
    }
  }
  ctx.log.info('running analyze…');
  const { analyzeCommand } = await import('./analyze.js');
  await analyzeCommand.run({ positionals: [], flags: {}, raw: [] }, ctx);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
