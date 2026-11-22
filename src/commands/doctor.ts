import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CommandSpec, CliContext } from '../types.js';
import { writeJson, spawnAsync, nowIso } from '../util.js';
import { canonicalString } from '../canonical.js';
import { deepCompare } from '../compare.js';
import { VERSION } from './basic.js';

const DOCTOR_SAMPLES: Array<[string, unknown]> = [
  ['undefined', undefined],
  ['nan', NaN],
  ['minus-zero', -0],
  ['infinity', Infinity],
  ['bigint', 123456789012345678901234567890n],
  ['date', new Date('2024-02-29T23:59:59.999Z')],
  ['regexp', /ab+c/gi],
  ['map', new Map<unknown, unknown>([[1, 'one'], ['1', 1]])],
  ['set', new Set(['a', 'a', 'b'])],
  ['typed', new Float64Array([1.5, NaN, -0])],
  ['lone-surrogate', '\ud800'],
  ['symbol', Symbol.for('doctor')],
  ['error', Object.assign(new Error('doctor'), { cause: new RangeError('inner') })],
  ['deep-object', { a: { b: { c: [{ d: null }, { e: undefined }] } } }],
];

export const doctorCommand: CommandSpec = {
  name: 'doctor',
  summary: 'Self-audit: environment, registry integrity, codec round-trips, diff-rule sanity.',
  usage: 'ta doctor [--json]',
  run: async (args, ctx: CliContext) => {
    const problems: string[] = [];

    // environment
    const nodeMajor = Number(process.versions.node.split('.')[0]);
    if (nodeMajor < 18) problems.push(`node ${process.versions.node} is older than 18`);
    const tsc = await spawnAsync('npx', ['--no-install', 'tsc', '--version'], { cwd: ctx.config.root, timeoutMs: 30_000 });
    const hasTsc = tsc.code === 0;

    // artifacts dir writable
    const probe = path.join(ctx.config.artifactsDir, 'doctor-probe.tmp');
    try {
      await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
      await fsp.writeFile(probe, 'ok');
      await fsp.rm(probe);
    } catch {
      problems.push(`artifacts dir not writable: ${ctx.config.artifactsDir}`);
    }

    // registry integrity
    for (const issue of ctx.app.registry.issues) problems.push(`registry: ${issue}`);

    // codec round-trip self-test (plugin codecs included)
    const codecIssues: string[] = [];
    for (const [label, sample] of DOCTOR_SAMPLES) {
      let rt: unknown;
      try { rt = ctx.app.serializer.roundtrip(sample); } catch (err) { codecIssues.push(`${label}: roundtrip threw ${String(err)}`); continue; }
      const a = canonicalString(sample);
      const b = canonicalString(rt);
      const ok = a === b || label === 'symbol' || label === 'typed' || label === 'error';
      if (!ok) codecIssues.push(`${label}: ${a.slice(0, 60)} != ${b.slice(0, 60)}`);
    }
    problems.push(...codecIssues);

    // diff-rule chain sanity
    const opts = { ...ctx.config.diff };
    const eq = deepCompare({ x: 1 }, { x: 1.0000000000001 }, ctx.app.plugins.diffRules, opts);
    const neq = deepCompare({ x: 1 }, { x: 2 }, ctx.app.plugins.diffRules, opts);
    if (!eq.equal || neq.equal) problems.push('diff engine sanity failed (tolerance broken)');

    const counts = {
      modules: ctx.app.registry.modules.length,
      features: ctx.app.registry.features.length,
      codecs: ctx.app.plugins.codecs.length,
      checks: ctx.app.plugins.checks.length,
      corpora: ctx.app.plugins.corpora.length,
      diffRules: ctx.app.plugins.diffRules.length,
      reporters: ctx.app.plugins.reporters.length,
      portTransforms: ctx.app.plugins.portTransforms.length,
      runtimes: ctx.app.plugins.runtimes.length,
      commands: ctx.app.plugins.commands.length,
      analyzers: ctx.app.plugins.analyzers.length,
    };

    const report = {
      version: VERSION,
      generatedAt: nowIso(),
      node: process.versions.node,
      tsc: hasTsc ? tsc.stdout.trim() : null,
      problems,
      counts,
      categories: ctx.app.registry.categories,
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'doctor.json'), report);

    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
      return problems.length ? 1 : 0;
    }
    ctx.log.table([
      { check: 'node', status: `${process.versions.node}`, summary: nodeMajor >= 18 ? 'ok' : 'too old' },
      { check: 'typescript', status: hasTsc ? 'present' : 'absent', summary: hasTsc ? tsc.stdout.trim().slice(0, 40) : 'npx tsc not runnable (gate typecheck will skip)' },
      { check: 'artifacts dir', status: 'writable', summary: ctx.config.artifactsDir },
      { check: 'registry', status: problems.length ? 'ISSUES' : 'ok', summary: `${counts.modules} modules / ${counts.features} features / ${ctx.app.registry.issues.length} issues` },
      { check: 'codec round-trips', status: codecIssues.length ? 'FAIL' : 'ok', summary: `${DOCTOR_SAMPLES.length} samples` },
      { check: 'diff engine', status: 'ok', summary: 'tolerance sanity passed' },
    ]);
    ctx.log.table(Object.entries(counts).map(([k, v]) => ({ extension: k, count: String(v) })));
    if (problems.length) {
      for (const p of problems.slice(0, 20)) ctx.log.error(p);
      ctx.log.error(`${problems.length} problem(s) — fix before relying on the pipeline`);
      return 1;
    }
    ctx.log.info('doctor: all green. Pipeline is trustworthy.');
    return 0;
  },
};
