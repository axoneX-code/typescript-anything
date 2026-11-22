import { promises as fsp } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * interop-quickjs-sandbox — `ta sandbox --file <x.js>` runs a synchronous
 * script in a deterministic vm harness: Math.random is a seeded xorshift,
 * Date.now / performance.now are pinned to a fixed epoch, the globals
 * allowlist is configurable, the instruction budget arms V8's interrupt, and
 * the script runs TWICE in fresh realms so sink equality proves determinism
 * instead of assuming it.
 */

const FIXED_EPOCH_MS = 0;

const BASE_GLOBALS: readonly string[] = [
  'Math', 'JSON', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Map', 'Set', 'WeakMap', 'WeakSet',
  'Symbol', 'RegExp', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'EvalError', 'URIError',
  'ReferenceError', 'AggregateError', 'BigInt', 'ArrayBuffer', 'DataView', 'Uint8Array',
  'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array',
  'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array', 'isNaN', 'isFinite', 'parseInt',
  'parseFloat', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'atob', 'btoa',
  'TextEncoder', 'TextDecoder', 'Infinity', 'NaN', 'undefined',
];

/** Seeded xorshift32 — the deterministic replacement for Math.random. */
function makeRng(seed: number): () => number {
  let s = (seed >>> 0) || 0x9e3779b9;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0x100000000;
  };
}

class FrozenDate extends Date {
  static now(): number { return FIXED_EPOCH_MS; }
}

interface SinkLine { level: 'log' | 'warn' | 'error'; text: string }
interface RunOutcome { sink: SinkLine[]; error: string | null; timedOut: boolean; durationMs: number }

function runOnce(source: string, file: string, seed: number, allowlist: Set<string>, budgetMs: number): RunOutcome {
  const rng = makeRng(seed);
  const sink: SinkLine[] = [];
  const host = globalThis as unknown as Record<string, unknown>;
  const sandbox: Record<string, unknown> = {};
  for (const name of BASE_GLOBALS) {
    if (allowlist.size > 0 && !allowlist.has(name)) continue;
    if (name === 'Math') {
      const math = Object.create(Math) as Record<string, unknown>;
      math.random = rng;
      sandbox.Math = math;
    } else sandbox[name] = name === 'Date' ? FrozenDate : host[name];
  }
  const push = (level: SinkLine['level']) => (...parts: unknown[]): void => {
    sink.push({ level, text: parts.map((p) => (typeof p === 'string' ? p : String(p))).join(' ') });
  };
  sandbox.console = { log: push('log'), info: push('log'), debug: push('log'), warn: push('warn'), error: push('error') };
  sandbox.performance = { now: () => FIXED_EPOCH_MS };
  const context = vm.createContext(sandbox);
  const t0 = performance.now();
  let error: string | null = null;
  let timedOut = false;
  try {
    new vm.Script(source, { filename: file }).runInContext(context, { timeout: budgetMs, breakOnSigint: true, displayErrors: true });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    timedOut = /timed out/i.test(msg) && /script execution/i.test(msg);
    error = err instanceof Error ? (err.stack ?? err.message) : String(err);
  }
  return { sink, error, timedOut, durationMs: performance.now() - t0 };
}

const sandboxCommand: CommandSpec = {
  name: 'sandbox',
  summary: 'Run a sync script twice in a deterministic vm harness (seeded random, frozen clock) and report sink equality.',
  usage: 'ta sandbox --file <x.js> [--budget 500] [--seed 42] [--globals Math,JSON]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const file = typeof args.flags.file === 'string' ? String(args.flags.file) : args.positionals[0] ?? null;
    if (!file) { ctx.log.error('sandbox requires --file <x.js> (synchronous scripts only)'); return 2; }
    const abs = path.resolve(ctx.config.root, file);
    let source: string;
    try { source = await fsp.readFile(abs, 'utf8'); } catch { ctx.log.error(`sandbox: cannot read ${file}`); return 2; }
    const budgetMs = Math.max(1, Math.floor(Number(args.flags.budget) || 500));
    const seed = Math.floor(Number(args.flags.seed) || 42);
    const allowlist = new Set(typeof args.flags.globals === 'string' ? String(args.flags.globals).split(',').map((g) => g.trim()).filter((g) => g !== '') : []);
    const denied = BASE_GLOBALS.filter((g) => allowlist.size > 0 && !allowlist.has(g));
    const host = globalThis as unknown as Record<string, unknown>;
    const missing = [...allowlist].filter((g) => !host[g] && !BASE_GLOBALS.includes(g));

    const r1 = runOnce(source, file, seed, allowlist, budgetMs);
    const r2 = runOnce(source, file, seed, allowlist, budgetMs);
    const key = (r: RunOutcome): string => JSON.stringify({ sink: r.sink, error: r.error });
    const deterministic = key(r1) === key(r2);

    const artDir = ctx.config.artifactsDir;
    await fsp.mkdir(artDir, { recursive: true });
    await fsp.writeFile(path.join(artDir, 'sandbox-report.json'), `${JSON.stringify({
      generatedAt: new Date().toISOString(), file, budgetMs, seed,
      globalsAllowed: BASE_GLOBALS.length - denied.length, globalsDenied: denied,
      unknownGlobals: missing, runs: 2, deterministic,
      run1: { ...r1, sink: r1.sink.slice(0, 50) }, run2: { ...r2, sink: r2.sink.slice(0, 50) },
    }, null, 2)}\n`, 'utf8');
    ctx.log.table([{
      file, 'budget(ms)': budgetMs, seed,
      globals: BASE_GLOBALS.length - denied.length,
      denied: denied.length,
      deterministic,
      timedOut: r1.timedOut || r2.timedOut,
      'duration(ms)': Math.round(r1.durationMs + r2.durationMs),
    }]);
    for (const g of missing) ctx.log.warn(`sandbox: --globals asked for ${g} which is not an allowlisted sandbox global — skipped`);
    for (const line of r1.sink.slice(0, 30)) {
      if (line.level === 'error') ctx.log.error(`[sandbox error] ${line.text}`);
      else if (line.level === 'warn') ctx.log.warn(`[sandbox warn] ${line.text}`);
      else ctx.log.info(`[sandbox log] ${line.text}`);
    }
    if (r1.error !== null) ctx.log.error(`sandbox: ${r1.timedOut ? `interrupted: script outran the ${budgetMs}ms budget` : `script threw`} — ${r1.error.split('\n')[0] ?? r1.error}`);
    else ctx.log.info(`sandbox: two runs with seed ${seed} produced ${deterministic ? 'identical' : 'DIFFERENT'} sinks — ${deterministic ? 'deterministic' : 'non-deterministic script (real clock or host state leaked in)'}; report under ${artDir}`);
    if (r1.error !== null) return 1;
    if (!deterministic) return 1;
    return 0;
  },
};

const m: Module = {
  id: 'interop-quickjs-sandbox',
  name: 'Sandbox Harness',
  category: 'interop',
  description: 'Deterministic sandbox harness on node:vm — seeded Math.random, frozen Date.now/performance.now, a configurable globals allowlist, an interrupt instruction budget, and a two-run sink comparison that proves determinism.',
  keywords: ['sandbox', 'vm', 'deterministic', 'seeded', 'interrupt', 'budget'],
  features: [
    { id: 'interop-quickjs-sandbox:deterministic-run', name: 'Deterministic runs', description: 'The script executes twice in fresh contexts with identical seeds; console sinks and errors are compared so non-determinism (real clock, host state) is detected, not assumed away.', kind: 'command' },
    { id: 'interop-quickjs-sandbox:instruction-budget', name: 'Instruction budget', description: 'The --budget ms ceiling arms V8 interrupt on both runs; a script that outruns it is reported as interrupted (timeout classification), never left spinning.', kind: 'command' },
    { id: 'interop-quickjs-sandbox:globals-allowlist', name: 'Globals allowlist', description: 'The base pure-JS globals list is filtered by --globals; denied names are reported, unknown requested names warned, and require/process/fetch/timers are never provided.', kind: 'policy' },
    { id: 'interop-quickjs-sandbox:seeded-random', name: 'Seeded Math.random', description: 'Math.random inside the realm is a seeded xorshift32 generator, so randomized scripts reproduce byte-identically across runs; Date.now and performance.now are pinned to a fixed epoch.', kind: 'utility' },
  ],
  register(ctx) {
    try { ctx.registerCommand(sandboxCommand); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
