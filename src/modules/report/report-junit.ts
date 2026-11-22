import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';
import { readJson, atomicWrite } from '../../util.js';

type GateCheckRow = { check: string; status: 'pass' | 'fail' | 'warn' | 'skip'; severity: string; summary: string; details?: string[] };
type GateFile = { passed?: boolean; checks?: GateCheckRow[]; durationMs?: number; startedAt?: string };

/** XML 1.0 escaping for attribute values and text nodes. */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const junitCommand: CommandSpec = {
  name: 'junit',
  summary: 'Convert .ta/gate.json into a JUnit-style testsuite XML at .ta/junit.xml.',
  description:
    'Renders one <testsuite name="ta gate"> with a <testcase> per gate check: failing checks get <failure>, warning checks get <failure> too (JUnit has no warn level), skipped checks get <skipped/>. The suite time attribute carries gate.durationMs in seconds, split evenly across cases. Built with manual string concatenation and full XML escaping — no XML library.',
  usage: 'ta junit',
  run: async (_args, ctx: CliContext) => {
    const gate = (await readJson(path.join(ctx.config.artifactsDir, 'gate.json'))) as GateFile | null;
    if (!gate || !Array.isArray(gate.checks)) {
      ctx.log.error('no .ta/gate.json found — run `ta gate` before `ta junit`');
      return 2;
    }
    const checks = gate.checks;
    const failures = checks.filter((c) => c.status === 'fail' || c.status === 'warn');
    const skipped = checks.filter((c) => c.status === 'skip');
    const durationMs = typeof gate.durationMs === 'number' ? gate.durationMs : 0;
    const perCaseSec = checks.length ? durationMs / checks.length / 1000 : 0;
    const time = (n: number): string => n.toFixed(3);

    const parts: string[] = [];
    parts.push('<?xml version="1.0" encoding="UTF-8"?>');
    parts.push(
      `<testsuite name="ta gate" tests="${checks.length}" failures="${failures.length}" errors="0" ` +
        `skipped="${skipped.length}" time="${time(durationMs / 1000)}">`,
    );
    checks.forEach((c) => {
      parts.push(
        `  <testcase name="${esc(c.check)}" classname="ta.gate" time="${time(perCaseSec)}">`,
      );
      if (c.status === 'fail' || c.status === 'warn') {
        const detail = (c.details ?? []).map((d) => '    ' + esc(d)).join('\n');
        const body = (detail ? detail + '\n' : '') + '  ';
        parts.push(
          `    <failure message="${esc(c.summary)}" type="${esc(c.severity || 'error')}">${body}</failure>`,
        );
      } else if (c.status === 'skip') {
        parts.push('    <skipped/>');
      }
      parts.push('  </testcase>');
    });
    parts.push('</testsuite>');
    parts.push('');

    const out = path.join(ctx.config.artifactsDir, 'junit.xml');
    await atomicWrite(out, parts.join('\n'));
    ctx.log.info(
      `.ta/junit.xml written — ${checks.length} tests, ${failures.length} failures, ${skipped.length} skipped ` +
        `(suite time ${(durationMs / 1000).toFixed(3)}s)`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'report-junit',
  name: 'JUnit Report',
  category: 'report',
  description: 'Renders the gate report as a JUnit-compatible XML testsuite so CI systems can surface per-check pass/fail/skip status.',
  keywords: ['junit', 'xml', 'xunit', 'ci', 'report', 'gate'],
  features: [
    { id: 'report-junit:junit-emit', name: 'JUnit emit', description: 'ta junit writes a JUnit-shaped XML document (xml declaration + single testsuite) to .ta/junit.xml atomically.', kind: 'command' },
    { id: 'report-junit:testcase-per-check', name: 'Testcase per check', description: 'Every gate check becomes one <testcase name="<check>" classname="ta.gate">; pass checks are empty elements, skips carry <skipped/>.', kind: 'command' },
    { id: 'report-junit:failure-escape', name: 'Failure escaping', description: 'Check names, summaries, and details are escaped for XML (&, <, >, ", \') via a manual esc() before embedding in attributes and text nodes.', kind: 'utility' },
    { id: 'report-junit:time-attr', name: 'Time attribute', description: 'The testsuite time attribute carries gate.durationMs in seconds and each testcase carries the per-check share, both formatted to 3 decimals.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(junitCommand);
  },
};

export default m;
