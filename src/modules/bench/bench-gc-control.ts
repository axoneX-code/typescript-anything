import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { spawnAsync, writeJson, nowIso } from '../../util.js';

/** Inline self-test executed under `node --expose-gc` in a child process. */
const SELF_TEST =
  "if (typeof global.gc === 'function') { global.gc(); global.gc(); console.log('gc-ok'); }" +
  " else { console.log('gc-missing'); process.exit(3); }";

const benchGcCommand: CommandSpec = {
  name: 'bench-gc',
  summary: 'Verifies --expose-gc availability via a spawned self-test and prints how to run GC-controlled benchmarks.',
  usage: 'ta bench-gc',
  run: async (_args, ctx: CliContext) => {
    ctx.log.info('Manual GC control for deterministic benchmarking:');
    ctx.log.info('  NODE_OPTIONS=--expose-gc ta bench --original <js> --ported <ts>');
    ctx.log.info('  node --expose-gc node_modules/.bin/ta bench ...          (same effect)');
    ctx.log.info('With --expose-gc the bench runner calls global.gc() before and after each measured side,');
    ctx.log.info('shrinking heap-delta noise. Determinism note: re-run the bench twice with GC control and');
    ctx.log.info('compare the CV reported by `ta bench-stats` before trusting small differences.');

    const here = typeof (globalThis as { gc?: unknown }).gc;
    if (here === 'function') ctx.log.info('this CLI process has global.gc available (--expose-gc active)');
    else ctx.log.warn(`this CLI process lacks --expose-gc (typeof global.gc === '${here}') — restart via NODE_OPTIONS=--expose-gc for GC-controlled runs`);

    const res = await spawnAsync(process.execPath, ['--expose-gc', '-e', SELF_TEST], {
      cwd: ctx.config.root,
      timeoutMs: 15_000,
    });
    const childOk = res.code === 0 && res.stdout.includes('gc-ok');
    if (childOk) {
      ctx.log.info(`self-test spawn: node --expose-gc -e <script> -> global.gc verified (exit ${res.code}, ${Math.round(res.durationMs)}ms)`);
    } else {
      ctx.log.warn(
        `self-test spawn failed (exit ${res.code}, timeout=${res.timedOut}) — ${
          res.stderr.trim() || res.stdout.trim() || 'no output'
        }`,
      );
    }

    await writeJson(path.join(ctx.config.artifactsDir, 'gc-check.json'), {
      checkedAt: nowIso(),
      cliProcessHasGc: here === 'function',
      selfTestSpawn: {
        ok: childOk,
        code: res.code,
        timedOut: res.timedOut,
        durationMs: Math.round(res.durationMs),
        stdout: res.stdout.trim(),
        stderr: res.stderr.trim().slice(0, 500),
      },
      docs: 'NODE_OPTIONS=--expose-gc ta bench',
    });
    ctx.log.info('gc-check.json written');
    return childOk ? 0 : 1;
  },
};

const m: Module = {
  id: 'bench-gc-control',
  name: 'Bench GC Control',
  category: 'bench',
  description: 'Checks --expose-gc availability with a spawned self-test and documents how to run GC-controlled, more deterministic benchmarks.',
  keywords: ['bench', 'gc', 'expose-gc', 'determinism', 'memory'],
  features: [
    { id: 'bench-gc-control:expose-gc-verify', name: 'Expose-gc verification', description: 'Reports whether global.gc exists in the current CLI process and in a spawned --expose-gc child.', kind: 'detector' },
    { id: 'bench-gc-control:self-test-spawn', name: 'Self-test spawn', description: 'Spawns `node --expose-gc -e` with an inline script that calls global.gc() twice and exits 3 when gc is missing.', kind: 'command' },
    { id: 'bench-gc-control:manual-gc-doc', name: 'Manual GC docs', description: 'Prints the NODE_OPTIONS=--expose-gc invocation pattern needed for GC-controlled `ta bench` runs.', kind: 'command' },
    { id: 'bench-gc-control:determinism-note', name: 'Determinism note', description: 'Advises re-running the bench twice under GC control and comparing CV via bench-stats before trusting small deltas.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(benchGcCommand);
  },
};

export default m;
