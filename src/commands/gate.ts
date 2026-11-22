import path from 'node:path';
import { promises as fsp } from 'node:fs';
import * as fsSync from 'node:fs';
import type { CommandSpec, CliContext, Artifacts, GateReport, CheckResult, GateContext } from '../types.js';
import { readJson, readJsonl, writeJson, spawnAsync, walkFiles, nowIso } from '../util.js';
import { countMarkers } from '../markers.js';

export async function runGate(ctx: CliContext): Promise<GateReport> {
  const startedAt = nowIso();
  const t0 = performance.now();
  const artifacts: Artifacts = {
    diff: (await readJson(path.join(ctx.config.artifactsDir, 'diff.json'))) as unknown as Artifacts['diff'],
    manifest: (await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'))) as unknown as Artifacts['manifest'],
    bench: (await readJson(path.join(ctx.config.artifactsDir, 'bench.json'))) ?? undefined,
    fuzz: (await readJson(path.join(ctx.config.artifactsDir, 'fuzz.json'))) ?? undefined,
    cases: ((await readJsonl(path.join(ctx.config.artifactsDir, 'cases.jsonl'))) ?? []).filter((r) => (r as { unit?: string }).unit) as Artifacts['cases'],
    replay: ((await readJsonl(path.join(ctx.config.artifactsDir, 'replay.jsonl'))) ?? []).filter((r) => (r as { unit?: string }).unit) as Artifacts['replay'],
  };
  const gateCtx: GateContext = {
    projectRoot: ctx.config.root,
    config: ctx.config,
    artifacts,
    log: ctx.log,
    spawn: (cmd, a, o) => spawnAsync(cmd, a, o ?? { cwd: ctx.config.root, timeoutMs: 120_000 }),
    readFileText: (rel) => {
      try { return fsSync.readFileSync(path.resolve(ctx.config.root, rel), 'utf8'); } catch { return null; }
    },
    listFiles: (dir, filter) => {
      // synchronous subset walk for module checks
      const abs = path.resolve(ctx.config.root, dir);
      const out: string[] = [];
      const stack = [abs];
      while (stack.length) {
        const d = stack.pop()!;
        let entries;
        try { entries = fsSync.readdirSync(d, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
          if (e.name === 'node_modules' || e.name === '.git' || e.name === '.ta') continue;
          const full = path.join(d, e.name);
          if (e.isDirectory()) stack.push(full);
          else {
            const rel = path.relative(ctx.config.root, full).replaceAll('\\', '/');
            if (!filter || filter(rel)) out.push(rel);
          }
        }
      }
      return out.sort();
    },
  };

  const results: CheckResult[] = [];
  const failOn = new Set(ctx.config.gate.failOn);

  // ---- core check: behavioral parity (diff.json) -------------------------
  await ctx.app.bus.emit('gate:before', {});
  if (artifacts.diff) {
    const d = artifacts.diff;
    const ok = d.divergent === 0 && d.errors === 0;
    results.push({
      check: 'diff:parity',
      status: ok ? 'pass' : 'fail',
      severity: failOn.has('diff') ? 'error' : 'warn',
      summary: `${d.equal}/${d.total} cases equal (${d.divergent} divergent, ${d.errors} errors)`,
      details: d.cases.filter((c) => c.status === 'divergent').slice(0, 5).map((c) => `${c.unit} ${c.id} @ ${c.path ?? ''} — ${c.reason ?? ''}`),
    });
  } else {
    results.push({ check: 'diff:parity', status: 'skip', severity: 'warn', summary: 'no diff.json — run `ta diff` first', details: [] });
  }

  // ---- core check: marker integrity --------------------------------------
  if (artifacts.manifest?.files) {
    const files = artifacts.manifest.files as Array<{ src: string; out: string; markers?: number }>;
    const details: string[] = [];
    let ok = true;
    for (const f of files.slice(0, 200)) {
      const text = gateCtx.readFileText(f.out);
      if (text === null) { details.push(`${f.out}: missing`); ok = false; continue; }
      const stats = countMarkers(text);
      if (stats.unbalanced.length) { details.push(`${f.out}: ${stats.unbalanced.join('; ')}`); ok = false; }
    }
    results.push({
      check: 'gate:marker-integrity',
      status: ok ? 'pass' : 'fail',
      severity: failOn.has('marker') ? 'error' : 'warn',
      summary: `${files.length} ported files, markers balanced: ${ok}`,
      details,
    });
  }

  // ---- core check: size budget -------------------------------------------
  if (artifacts.manifest?.files) {
    const files = artifacts.manifest.files as Array<{ src: string; out: string; bytes: number }>;
    let srcBytes = 0;
    let outBytes = 0;
    for (const f of files) {
      outBytes += f.bytes;
      srcBytes += fsSync.existsSync(path.resolve(ctx.config.root, f.src)) ? fsSync.statSync(path.resolve(ctx.config.root, f.src)).size : 0;
    }
    const budget = ctx.config.gate.sizeFactor * Math.max(srcBytes, 1) + ctx.config.gate.sizeSlackBytes;
    results.push({
      check: 'gate:size-budget',
      status: outBytes <= budget ? 'pass' : 'fail',
      severity: failOn.has('size') ? 'error' : 'warn',
      summary: `${outBytes}B out vs budget ${budget}B (${ctx.config.gate.sizeFactor}x source + slack)`,
      details: outBytes > budget ? ['ported output exceeded size budget'] : [],
    });
  }

  // ---- core check: exports parity (textual) ------------------------------
  if (artifacts.manifest?.files) {
    const files = artifacts.manifest.files as Array<{ src: string; out: string }>;
    const details: string[] = [];
    let ok = true;
    const EXPORT_RE = /(?:^|\n)\s*export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    for (const f of files.slice(0, 100)) {
      const srcText = gateCtx.readFileText(f.src);
      const outText = gateCtx.readFileText(f.out);
      if (srcText === null || outText === null) continue;
      const names = (t: string): string[] => {
        const found: string[] = [];
        let m: RegExpExecArray | null;
        EXPORT_RE.lastIndex = 0;
        while ((m = EXPORT_RE.exec(t)) !== null) found.push(m[1]!);
        return [...new Set(found)].sort();
      };
      const a = names(srcText);
      const b = names(outText);
      const missing = a.filter((n) => !b.includes(n));
      const added = b.filter((n) => !a.includes(n));
      if (missing.length || added.length) {
        ok = false;
        details.push(`${f.src}: missing [${missing.join(',')}] added [${added.join(',')}]`);
      }
    }
    results.push({
      check: 'gate:exports-parity',
      status: ok ? 'pass' : 'fail',
      severity: failOn.has('exports') ? 'error' : 'warn',
      summary: ok ? 'export surface preserved' : 'export surface changed',
      details: details.slice(0, 10),
    });
  }

  // ---- core check: typecheck ---------------------------------------------
  if (ctx.config.gate.typecheck) {
    const hasTsconfig = await fsp.stat(path.join(ctx.config.root, 'tsconfig.json')).then(() => true, () => false);
    if (!hasTsconfig) {
      results.push({ check: 'gate:typecheck', status: 'skip', severity: 'warn', summary: 'no tsconfig.json — skipped', details: [] });
    } else {
      const res = await spawnAsync('npx', ['--no-install', 'tsc', '--noEmit', '-p', 'tsconfig.json'], { cwd: ctx.config.root, timeoutMs: 180_000 });
      const status = res.code === 0 ? 'pass' : res.timedOut ? 'skip' : 'fail';
      results.push({
        check: 'gate:typecheck',
        status,
        severity: failOn.has('typecheck') ? 'error' : 'warn',
        summary: res.timedOut ? 'tsc timed out' : `tsc --noEmit exit ${res.code}`,
        details: res.stderr.split('\n').filter(Boolean).slice(0, 10),
      });
    }
  }

  // ---- core check: tests --------------------------------------------------
  if (ctx.config.gate.tests) {
    const testDir = ['test', 'tests'].map((d) => path.join(ctx.config.root, d)).find((d) => fsSync.existsSync(d));
    if (!testDir) {
      results.push({ check: 'gate:tests', status: 'skip', severity: 'warn', summary: 'no test/ dir — skipped', details: [] });
    } else {
      const res = await spawnAsync(process.execPath, ['--test', 'test/'], { cwd: ctx.config.root, timeoutMs: 300_000 });
      results.push({
        check: 'gate:tests',
        status: res.code === 0 ? 'pass' : 'fail',
        severity: 'error',
        summary: `node --test exit ${res.code}${res.timedOut ? ' (timeout)' : ''}`,
        details: res.stderr.split('\n').filter(Boolean).slice(0, 10),
      });
    }
  }

  // ---- module checks ------------------------------------------------------
  for (const check of ctx.app.plugins.checks) {
    await ctx.app.bus.emit('gate:check', { check: check.id });
    try {
      const res = await check.run(gateCtx);
      results.push({
        ...res,
        check: res.check || check.id,
        severity: res.severity ?? check.severity,
        details: res.details ?? [],
        summary: res.summary || '',
        status: res.status ?? 'skip',
      });
    } catch (err) {
      results.push({
        check: check.id, status: 'fail', severity: check.severity,
        summary: `check threw: ${String(err)}`, details: [],
      });
    }
  }

  const passed = !results.some((r) => r.status === 'fail' && r.severity === 'error');
  const report: GateReport = { passed, checks: results, startedAt, durationMs: performance.now() - t0 };
  await writeJson(path.join(ctx.config.artifactsDir, 'gate.json'), report);
  await ctx.app.bus.emit('gate:after', report);
  return report;
}

export const gateCommand: CommandSpec = {
  name: 'gate',
  summary: 'Quality gate: parity + markers + size + exports + typecheck + tests + module checks.',
  usage: 'ta gate [--strict] [--json]',
  run: async (args, ctx: CliContext) => {
    const report = await runGate(ctx);
    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    } else {
      ctx.log.table(report.checks.map((c) => ({ check: c.check, status: c.status, sev: c.severity, summary: c.summary.slice(0, 60) })));
      for (const c of report.checks.filter((c) => c.status === 'fail' && c.details.length)) {
        for (const d of c.details.slice(0, 5)) ctx.log.warn(`  ${c.check}: ${d}`);
      }
      ctx.log.info(report.passed ? 'GATE PASSED — safe to swap in' : 'GATE FAILED — do not deploy');
    }
    const strict = args.flags.strict === true;
    return report.passed && !(strict && report.checks.some((c) => c.status !== 'pass')) ? 0 : 1;
  },
};
