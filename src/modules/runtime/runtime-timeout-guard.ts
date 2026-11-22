import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { spawnAsync, writeJson, nowIso } from '../../util.js';

/**
 * Timeout guard error. Carries the label of the guarded operation and the
 * budget it blew, so reporters can name the exact hung step.
 */
export class TimeoutGuardError extends Error {
  readonly label: string;
  readonly limitMs: number;

  constructor(label: string, limitMs: number) {
    super(`timeout-guard: '${label}' exceeded its ${limitMs}ms budget`);
    this.name = 'TimeoutGuardError';
    this.label = label;
    this.limitMs = limitMs;
  }
}

/**
 * Race a promise against a wall-clock budget. When the budget wins, the
 * awaiting caller receives a labeled TimeoutGuardError. The losing promise is
 * NOT aborted (the guard races; cancellation is the caller's job) and the
 * timer is always cleared when the race settles.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const guard = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TimeoutGuardError(label, ms)), Math.max(0, ms));
  });
  try {
    return await Promise.race([promise, guard]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface ProbeRow {
  probe: string;
  label: string;
  expected: string;
  observed: string;
  durationMs: number;
  verdict: 'pass' | 'fail';
}

const timeoutTestCommand: CommandSpec = {
  name: 'timeout-test',
  summary: 'Smoke-verifies the timeout machinery: an in-process race, a spawned sleep killed at its budget, and duration floors.',
  usage: 'ta timeout-test [--sleep 500] [--timeout 50]',
  run: async (args, ctx: CliContext) => {
    const sleepMs = Math.max(100, Math.floor(Number(args.flags.sleep) || 500));
    // The budget must stay strictly below the sleep so the kill is observable.
    const limitMs = Math.min(Math.max(10, Math.floor(Number(args.flags.timeout) || 50)), sleepMs - 10);
    const probes: ProbeRow[] = [];

    // --- 1. in-process race-timeout -----------------------------------------
    const raceStart = performance.now();
    let raceErr: unknown = null;
    try {
      await withTimeout(sleep(sleepMs), limitMs, 'inproc-sleep');
    } catch (err) {
      raceErr = err;
    }
    const raceMs = performance.now() - raceStart;
    const raceGuard = raceErr instanceof TimeoutGuardError ? raceErr : null;
    const raceOk = raceGuard !== null;
    probes.push({
      probe: 'race-timeout',
      label: raceOk ? raceGuard.label : '',
      expected: `TimeoutGuardError thrown within ${limitMs}ms (before the ${sleepMs}ms sleep resolves)`,
      observed: raceOk
        ? `${raceGuard.constructor.name} label='${raceGuard.label}' after ${Math.round(raceMs)}ms`
        : `resolved normally after ${Math.round(raceMs)}ms`,
      durationMs: Math.round(raceMs),
      verdict: raceOk && raceMs < sleepMs && raceMs >= Math.max(0, limitMs - 5) ? 'pass' : 'fail',
    });

    // --- 2. spawned kill-verify --------------------------------------------
    const killScript = `setTimeout(() => {}, ${sleepMs});`;
    const killed = await spawnAsync(process.execPath, ['-e', killScript], { timeoutMs: limitMs });
    probes.push({
      probe: 'kill-verify',
      label: 'spawn-sleep',
      expected: `child SIGKILLed at the ${limitMs}ms budget: code null, timedOut true`,
      observed: `code=${killed.code} timedOut=${killed.timedOut} duration=${Math.round(killed.durationMs)}ms`,
      durationMs: Math.round(killed.durationMs),
      verdict: killed.timedOut && killed.code === null && killed.durationMs < sleepMs ? 'pass' : 'fail',
    });

    // --- 3. control run + duration floors -----------------------------------
    const control = await spawnAsync(process.execPath, ['-e', killScript], { timeoutMs: sleepMs + 2_500 });
    const controlFloorOk = control.durationMs >= Math.max(0, sleepMs - 5) && !control.timedOut;
    probes.push({
      probe: 'duration-floor',
      label: 'spawn-control',
      expected: `untouched run lives ~${sleepMs}ms (>= ${sleepMs - 5}ms) and is not flagged timedOut`,
      observed: `code=${control.code} timedOut=${control.timedOut} duration=${Math.round(control.durationMs)}ms`,
      durationMs: Math.round(control.durationMs),
      verdict: controlFloorOk ? 'pass' : 'fail',
    });

    // --- 4. label report -----------------------------------------------------
    const message = raceErr instanceof TimeoutGuardError ? raceErr.message : '';
    probes.push({
      probe: 'label-report',
      label: 'inproc-sleep',
      expected: `error message names the label and budget: contains 'inproc-sleep' and '${limitMs}ms'`,
      observed: message || '(no error was raised)',
      durationMs: Math.round(raceMs),
      verdict: message.includes('inproc-sleep') && message.includes(`${limitMs}ms`) ? 'pass' : 'fail',
    });

    ctx.log.table(probes.map((p) => ({
      probe: p.probe,
      label: p.label || '-',
      verdict: p.verdict,
      'duration(ms)': p.durationMs,
      observed: p.observed,
    })));
    const failed = probes.filter((p) => p.verdict === 'fail');
    await writeJson(path.join(ctx.config.artifactsDir, 'timeout-test.json'), {
      generatedAt: nowIso(),
      params: { sleepMs, limitMs },
      probes,
      allPassed: failed.length === 0,
    });
    ctx.log.info(
      `timeout-test.json written — ${probes.length - failed.length}/${probes.length} probes passed (budget ${limitMs}ms vs sleep ${sleepMs}ms)`,
    );
    return failed.length === 0 ? 0 : 1;
  },
};

const m: Module = {
  id: 'runtime-timeout-guard',
  name: 'Timeout Guard',
  category: 'runtime',
  description:
    'A wall-clock guard for promise-based execution: withTimeout races a labeled timeout, and the timeout-test command smoke-verifies in-process races and spawned kills end to end.',
  keywords: ['timeout', 'guard', 'race', 'kill', 'deadline', 'budget'],
  features: [
    {
      id: 'runtime-timeout-guard:race-timeout',
      name: 'Race timeout',
      description:
        'withTimeout races the guarded promise against a timer; the loser is not aborted but the awaiting caller is released with a TimeoutGuardError.',
      kind: 'utility',
    },
    {
      id: 'runtime-timeout-guard:kill-verify',
      name: 'Kill verify',
      description:
        'Spawns `node -e` with a pending timer under a smaller budget and verifies the child was SIGKILLed: code null, timedOut true, shorter than the natural sleep.',
      kind: 'command',
    },
    {
      id: 'runtime-timeout-guard:label-report',
      name: 'Label report',
      description:
        'Timeout errors carry the operation label and budget; the smoke run asserts both appear in the message so reports name the hung step.',
      kind: 'utility',
    },
    {
      id: 'runtime-timeout-guard:duration-floor',
      name: 'Duration floor',
      description:
        'A control run without the guard must live at least the sleep duration, proving killed runs were cut short by the budget rather than fast paths.',
      kind: 'command',
    },
  ],
  register(ctx) {
    ctx.registerCommand(timeoutTestCommand);
  },
};

export default m;
