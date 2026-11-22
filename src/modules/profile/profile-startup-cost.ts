import { existsSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * profile-startup-cost — a gate check measuring cold vs warm startup of the
 * project entry: the first spawn after pinning the environment is the cold
 * run, four follow-up spawns give a warm median, and their delta is the
 * warmup cost (page cache + first-touch overhead). The child environment is
 * pinned (NODE_ENV, TZ, LANG, NODE_OPTIONS dropped) so runs stay comparable.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
}

/** Resolve the startup target: entry file, package main, built CLI, or bare node. */
function resolveTarget(gctx: GateContext): { args: string[]; label: string } | null {
  const root = gctx.config.root;
  const entry = gctx.config.entry;
  if (typeof entry === 'string' && entry.length > 0 && existsSync(entry)) return { args: [entry], label: `entry ${path.relative(root, entry)}` };
  const main = path.join(root, 'package.json');
  if (existsSync(main)) {
    try {
      const pkg = JSON.parse(gctx.readFileText('package.json') ?? 'null') as { main?: unknown };
      if (typeof pkg.main === 'string' && pkg.main.length > 0) {
        const mainAbs = path.resolve(root, pkg.main);
        if (existsSync(mainAbs)) return { args: [mainAbs], label: `package main ${pkg.main}` };
      }
    } catch {
      /* malformed package.json — fall through */
    }
  }
  const distCli = path.join(root, 'dist', 'cli.js');
  if (existsSync(distCli)) return { args: [distCli], label: 'dist/cli.js' };
  return null;
}

/** Pinned child env for comparable runs. */
function pinnedEnv(): { env: Record<string, string>; pins: string[] } {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string') env[k] = v;
  env.NODE_ENV = 'production';
  env.TZ = 'UTC';
  env.LANG = 'C.UTF-8';
  delete env.NODE_OPTIONS;
  delete env.NODE_COMPILE_CACHE;
  return { env, pins: ['NODE_ENV=production', 'TZ=UTC', 'LANG=C.UTF-8', 'NODE_OPTIONS dropped', 'NODE_COMPILE_CACHE dropped'] };
}

const m: Module = {
  id: 'profile-startup-cost',
  name: 'Startup Cost',
  category: 'profile',
  description: 'Gate check measuring cold versus warm startup of the project entry under a pinned environment, reporting the warmup delta between the first spawn and the warm-median of the follow-up spawns.',
  keywords: ['startup', 'cold', 'warm', 'benchmark', 'entry'],
  features: [
    { id: 'profile-startup-cost:cold-run', name: 'Cold run', description: 'The first spawn of the resolved target (config entry, package main, or dist/cli.js) is timed as the cold run; its exit code is reported.', kind: 'check' },
    { id: 'profile-startup-cost:warm-run', name: 'Warm runs', description: 'Four follow-up spawns of the same target are timed and aggregated into a warm median plus the individual readings.', kind: 'check' },
    { id: 'profile-startup-cost:delta', name: 'Warmup delta', description: 'cold minus warm-median is the warmup cost (page cache and first-touch work), warned when it exceeds startupDeltaWarnMs (default 150ms).', kind: 'check' },
    { id: 'profile-startup-cost:env-pin', name: 'Env pin', description: 'Child env is pinned (NODE_ENV=production, TZ=UTC, LANG=C.UTF-8, NODE_OPTIONS and NODE_COMPILE_CACHE dropped) and the applied pins are listed for comparability.', kind: 'check' },
  ],
  register(ctx) {
    const startupCheck: GateCheck = {
      id: 'profile-startup-cost:measure',
      name: 'Cold vs warm startup audit',
      severity: 'warn',
      description: 'Measures the entry startup cost cold and warm with a pinned environment and warns on a large warmup delta.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'profile-startup-cost:measure';
        try {
          const target = resolveTarget(gctx);
          if (target === null) {
            return res(id, 'skip', 'warn', 'no runnable target found (config entry, package main, dist/cli.js) — startup cost skipped', []);
          }
          const { env, pins } = pinnedEnv();
          const timeoutMs = Math.min(60_000, Math.max(10_000, gctx.config.bench.timeoutMs));
          const spawnOnce = async (): Promise<{ ms: number; code: number | null }> => {
            const out = await gctx.spawn(process.execPath, target.args, { cwd: gctx.config.root, env, timeoutMs });
            return { ms: Math.round(out.durationMs), code: out.code };
          };
          const cold = await spawnOnce();
          const warms: Array<{ ms: number; code: number | null }> = [];
          for (let i = 0; i < 4; i++) warms.push(await spawnOnce());
          const warmMedian = median(warms.map((w) => w.ms));
          const delta = cold.ms - warmMedian;
          const deltaPct = warmMedian > 0 ? Math.round((delta / warmMedian) * 100) : 0;
          const warnRaw: unknown = gctx.config.raw.startupDeltaWarnMs;
          const warnMs = typeof warnRaw === 'number' && warnRaw > 0 ? warnRaw : 150;
          const details: string[] = [
            `target: ${target.label} (node ${target.args.map((a) => path.relative(gctx.config.root, a)).join(' ') || '(bare)'})`,
            `env pin: ${pins.join(', ')}`,
            `cold run: ${cold.ms}ms (exit ${cold.code ?? 'signal'})`,
            `warm runs: ${warms.map((w) => w.ms).join(', ')}ms — median ${warmMedian}ms`,
            `delta: cold - warm median = ${delta}ms (${deltaPct}% of warm) vs warn threshold ${warnMs}ms`,
          ];
          if (delta > warnMs) {
            return res(id, 'warn', 'warn', `warmup cost ${delta}ms > ${warnMs}ms threshold — the first run pays ${deltaPct}% more than warm`, details);
          }
          return res(id, 'pass', 'warn', `startup cost stable — cold ${cold.ms}ms vs warm median ${warmMedian}ms (delta ${delta}ms <= ${warnMs}ms)`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(startupCheck);
  },
};

export default m;
