import path from 'node:path';
import type { CommandSpec, CliContext, SourceFile } from '../types.js';
import { walkFiles, writeJson, nowIso } from '../util.js';

const EXPORT_RE = /(?:^|\n)\s*export\s+(default\s+)?(?:async\s+)?(function\*?|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)?/g;

export const analyzeCommand: CommandSpec = {
  name: 'analyze',
  summary: 'Inventory the project: files, JS vs TS, exports, module findings.',
  usage: 'ta analyze [--entry <dir>] [--json]',
  run: async (args, ctx: CliContext) => {
    const entryFlag = typeof args.flags.entry === 'string' ? args.flags.entry : null;
    const root = entryFlag ? path.resolve(ctx.config.root, entryFlag) : ctx.config.entry;
    await ctx.app.bus.emit('analyze:start', { root });
    const files = await walkFiles(root);
    const code = files.filter((f) => ['js', 'ts', 'tsx', 'jsx', 'mjs', 'cjs', 'mts', 'cts'].includes(f.ext));
    let fnExports = 0;
    let classExports = 0;
    let valueExports = 0;
    const units: { file: string; exports: number }[] = [];
    for (const f of code) {
      await ctx.app.bus.emit('analyze:file', { file: f.path });
      const counts = { fn: 0, cls: 0, val: 0 };
      const text = f.text ?? '';
      let m: RegExpExecArray | null;
      EXPORT_RE.lastIndex = 0;
      while ((m = EXPORT_RE.exec(text)) !== null) {
        if (m[2]?.startsWith('function')) counts.fn++;
        else if (m[2] === 'class') counts.cls++;
        else counts.val++;
      }
      fnExports += counts.fn; classExports += counts.cls; valueExports += counts.val;
      units.push({ file: f.path, exports: counts.fn + counts.cls + counts.val });
    }
    units.sort((a, b) => b.exports - a.exports);

    let findings: Awaited<ReturnType<typeof collectModuleFindings>>;
    if (code.length) {
      findings = await collectModuleFindings(ctx, files);
    } else {
      findings = [];
    }

    const analysis = {
      generatedAt: nowIso(),
      root,
      files: {
        total: files.length,
        code: code.length,
        typescript: code.filter((f) => f.isTypescript).length,
        javascript: code.filter((f) => !f.isTypescript).length,
        bytes: files.reduce((a, f) => a + f.bytes, 0),
        lines: files.reduce((a, f) => a + f.lines, 0),
      },
      exports: { functions: fnExports, classes: classExports, values: valueExports },
      findings,
      topUnits: units.slice(0, 25),
    };
    await writeJson(path.join(ctx.config.artifactsDir, 'analysis.json'), analysis);
    await ctx.app.bus.emit('analyze:end', analysis);

    if (args.flags.json === true) {
      process.stdout.write(JSON.stringify(analysis, null, 2) + '\n');
    } else {
      ctx.log.table([
        { metric: 'files', value: analysis.files.total },
        { metric: 'js / ts', value: `${analysis.files.javascript} / ${analysis.files.typescript}` },
        { metric: 'exports (fn/class/val)', value: `${fnExports}/${classExports}/${valueExports}` },
        { metric: 'findings', value: String(findings.length) },
      ]);
      const sev = { error: 0, warn: 0, info: 0 };
      for (const f of findings) sev[f.severity]++;
      if (findings.length) ctx.log.warn(`findings: ${sev.error} error / ${sev.warn} warn / ${sev.info} info`);
      ctx.log.info(`analysis written to ${path.join(ctx.config.artifactsDir, 'analysis.json')}`);
    }
    return 0;
  },
};

async function collectModuleFindings(ctx: CliContext, files: SourceFile[]) {
  const all = [];
  for (const an of ctx.app.plugins.analyzers) {
    try {
      const res = await an.analyze({
        projectRoot: ctx.config.root,
        config: ctx.config,
        files,
        log: ctx.log,
      });
      all.push(...res);
    } catch (err) {
      ctx.log.warn(`analyzer '${an.id}' failed: ${String(err)}`);
    }
  }
  return all;
}
