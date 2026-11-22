import { constants as osConstants } from 'node:os';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * record-signal-capture — arms observation probes for a fixed set of signals
 * at record:before. Each received signal is recorded with its timestamp and
 * the pre-existing handler census. Signals that had no user handler get the
 * default disposition restored (probe removed + one guarded re-raise), so
 * capturing never swallows Ctrl+C/SIGTERM. The capture table is flushed to
 * .ta/signals.json at record:after and rendered by a report section; replay
 * reads evidence only and never re-delivers signals.
 */
const CAPTURED_SIGNALS: readonly string[] = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGUSR2', 'SIGWINCH'];

interface SignalEvent {
  signal: string;
  at: string;
  preExistingHandlers: number;
  dispositionAfterCapture: 'user-handled' | 'default-restored' | 'default-restore-failed';
}

function signalNumber(sig: string): number {
  const no = (osConstants.signals as Record<string, number | undefined>)[sig];
  return typeof no === 'number' ? no : -1;
}

async function readJsonQuiet(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const m: Module = {
  id: 'record-signal-capture',
  name: 'Signal Capture',
  category: 'record',
  description: 'Captures signals received during recording with handler counts and disposition tracking, restores default dispositions for unhandled signals, and flushes the capture table to .ta/signals.json with a report section.',
  keywords: ['signal', 'sigint', 'sigterm', 'handlers', 'disposition', 'replay'],
  features: [
    { id: 'record-signal-capture:signal-probes', name: 'Signal probes', description: 'record:before arms probes for SIGINT, SIGTERM, SIGHUP, SIGUSR2 and SIGWINCH; every delivery is recorded with an ISO timestamp and the signal name.', kind: 'hook' },
    { id: 'record-signal-capture:handler-census', name: 'Handler census', description: 'For each probed signal the pre-existing listener count is captured before installation and recorded again with each delivery, showing how many user handlers ran.', kind: 'hook' },
    { id: 'record-signal-capture:disposition-restore', name: 'Disposition restore', description: 'Signals with zero user handlers get the default disposition restored: the probe is removed and the signal re-raised once (guarded, exitCode 128+signo fallback), so capture never swallows Ctrl+C.', kind: 'policy' },
    { id: 'record-signal-capture:replay-safe-report', name: 'Replay-safe report', description: 'record:after removes remaining probes, flushes the capture table to .ta/signals.json and a report section renders it — replay reads evidence only, it never re-delivers signals or re-invokes handlers.', kind: 'report' },
  ],
  register(ctx) {
    const captured: SignalEvent[] = [];
    const installed = new Map<string, () => void>();

    ctx.on('record:before', () => {
      try {
        captured.length = 0; // each record run gets a fresh capture window
        for (const sig of CAPTURED_SIGNALS) {
          if (installed.has(sig)) continue; // watch-mode re-runs keep one probe per signal
          const preExisting = process.listenerCount(sig);
          const handler = (): void => {
            const at = new Date().toISOString();
            if (preExisting > 0) {
              captured.push({ signal: sig, at, preExistingHandlers: preExisting, dispositionAfterCapture: 'user-handled' });
              ctx.log.info(`signal-capture: ${sig} received — ${preExisting} user handler(s) ran`);
              return; // observation only: user handlers still run normally
            }
            captured.push({ signal: sig, at, preExistingHandlers: 0, dispositionAfterCapture: 'default-restored' });
            ctx.log.info(`signal-capture: ${sig} received with no user handler — restoring default disposition`);
            try {
              process.removeListener(sig, handler);
              installed.delete(sig);
              process.kill(process.pid, sig);
            } catch {
              captured[captured.length - 1].dispositionAfterCapture = 'default-restore-failed';
              const no = signalNumber(sig);
              if (no >= 0) process.exitCode = 128 + no;
            }
          };
          process.on(sig, handler);
          installed.set(sig, handler);
        }
        ctx.log.info(`signal-capture: probes armed for ${CAPTURED_SIGNALS.join(', ')}`);
      } catch (err) {
        ctx.log.warn(`record-signal-capture: arming failed: ${String(err)}`);
      }
    });

    ctx.on('record:after', async () => {
      try {
        for (const [sig, handler] of installed) {
          try {
            process.removeListener(sig, handler);
          } catch {
            // already removed during a re-raise
          }
        }
        installed.clear();
        const histogram: Record<string, number> = {};
        for (const event of captured) histogram[event.signal] = (histogram[event.signal] ?? 0) + 1;
        const artifact = {
          runAt: new Date().toISOString(),
          probedSignals: CAPTURED_SIGNALS,
          captured,
          count: captured.length,
          histogram,
          note: 'probes were removed at record:after; dispositions restored to their pre-record state',
        };
        const file = path.join(ctx.config.artifactsDir, 'signals.json');
        await writeJsonAtomic(file, artifact);
        ctx.log.info(`signal-capture: ${captured.length} signal(s) captured -> ${path.basename(file)}`);
      } catch (err) {
        ctx.log.warn(`record-signal-capture: flush failed: ${String(err)}`);
      }
    });

    const section: ReporterSection = {
      id: 'record-signal-capture',
      title: 'Signal capture',
      order: 600,
      description: 'Signals received during recording with handler counts and dispositions, from .ta/signals.json.',
      render: async (rctx: ReportContext): Promise<string> => {
        const data = await readJsonQuiet(path.join(rctx.config.artifactsDir, 'signals.json'));
        if (data === null) {
          return '_No signal capture artifact — run `ta record` with this module enabled to capture received signals._';
        }
        const events = Array.isArray(data['captured']) ? (data['captured'] as Array<Record<string, unknown>>) : [];
        if (events.length === 0) {
          return ['### Signal capture', '', '- **0 signals received** during the recording window — no interruption evidence.', ''].join('\n');
        }
        const lines: string[] = ['### Signal capture', '', `Probed: ${CAPTURED_SIGNALS.join(', ')}`, '', '| signal | at | user handlers | disposition after capture |', '| --- | --- | --- | --- |'];
        for (const event of events.slice(0, 20)) {
          lines.push(`| ${String(event['signal'] ?? '?')} | ${String(event['at'] ?? '?')} | ${String(event['preExistingHandlers'] ?? 0)} | ${String(event['dispositionAfterCapture'] ?? '?')} |`);
        }
        lines.push('', '_Source: .ta/signals.json (produced during `ta record`)._');
        return lines.join('\n');
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
