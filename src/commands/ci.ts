import type { CommandSpec, CliContext } from '../types.js';
import { runGate } from './gate.js';

/** CI mode: gate + GitHub workflow-command annotations + hard exit code. */
export const ciCommand: CommandSpec = {
  name: 'ci',
  summary: 'CI mode: run the gate, emit GitHub annotations, exit hard on failure.',
  usage: 'ta ci [--strict]',
  run: async (args, ctx: CliContext) => {
    const report = await runGate(ctx);
    for (const c of report.checks) {
      if (c.status === 'fail') {
        const level = c.severity === 'error' ? 'error' : 'warning';
        process.stdout.write(`::${level} title=${JSON.stringify(c.check)}::${escapeAnn(c.summary)}\n`);
        for (const d of c.details.slice(0, 10)) {
          process.stdout.write(`::${level} title=${JSON.stringify(c.check)}::${escapeAnn(d)}\n`);
        }
      } else if (c.status === 'skip') {
        process.stdout.write(`::notice title=${JSON.stringify(c.check)}::${escapeAnn(c.summary)}\n`);
      }
    }
    await ctx.app.bus.emit('ci:summary', report);
    ctx.log.info(`ci: gate ${report.passed ? 'passed' : 'FAILED'} in ${Math.round(report.durationMs)}ms (${report.checks.length} checks)`);
    const strict = args.flags.strict === true;
    return report.passed && !(strict && report.checks.some((c) => c.status !== 'pass')) ? 0 : 1;
  },
};

function escapeAnn(s: string): string {
  return s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(':', '%3A');
}
