import path from 'node:path';
import type { CommandSpec, CliContext, Artifacts } from '../types.js';
import { readJson, readJsonl, writeJson, nowIso, atomicWrite } from '../util.js';

export const reportCommand: CommandSpec = {
  name: 'report',
  summary: 'Aggregate all artifacts into REPORT.md / REPORT.html (core summary + module sections).',
  usage: 'ta report [--format markdown|html|json]',
  run: async (args, ctx: CliContext) => {
    const artifacts: Artifacts = {
      analysis: (await readJson(path.join(ctx.config.artifactsDir, 'analysis.json'))) ?? undefined,
      cases: ((await readJsonl(path.join(ctx.config.artifactsDir, 'cases.jsonl'))) ?? []).filter((r) => (r as { unit?: string }).unit) as Artifacts['cases'],
      replay: ((await readJsonl(path.join(ctx.config.artifactsDir, 'replay.jsonl'))) ?? []).filter((r) => (r as { unit?: string }).unit) as Artifacts['replay'],
      diff: (await readJson(path.join(ctx.config.artifactsDir, 'diff.json'))) as unknown as Artifacts['diff'],
      gate: (await readJson(path.join(ctx.config.artifactsDir, 'gate.json'))) as unknown as Artifacts['gate'],
      bench: (await readJson(path.join(ctx.config.artifactsDir, 'bench.json'))) ?? undefined,
      fuzz: (await readJson(path.join(ctx.config.artifactsDir, 'fuzz.json'))) ?? undefined,
      shadow: (await readJson(path.join(ctx.config.artifactsDir, 'shadow.json'))) ?? undefined,
      manifest: (await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'))) ?? undefined,
    };

    const stats = { modules: ctx.app.registry.modules.length, features: ctx.app.registry.features.length };
    const rctx = { projectRoot: ctx.config.root, config: ctx.config, artifacts, log: ctx.log, stats };

    await ctx.app.bus.emit('report:before', stats);
    const sections: string[] = [renderCoreSummary(rctx)];
    const reporters = [...ctx.app.plugins.reporters].sort((a, b) => a.order - b.order);
    for (const r of reporters) {
      try {
        const md = await r.render(rctx);
        if (md && md.trim()) sections.push(md.trim());
      } catch (err) {
        ctx.log.warn(`reporter '${r.id}' failed: ${String(err)}`);
      }
    }
    const markdown = sections.join('\n\n---\n\n') + '\n';
    const format = typeof args.flags.format === 'string' ? String(args.flags.format) : ctx.config.report.format;

    if (format === 'json') {
      await writeJson(path.join(ctx.config.artifactsDir, 'report.json'), { generatedAt: nowIso(), stats, sections });
      ctx.log.info('report.json written');
      return 0;
    }
    if (format === 'html') {
      const html = wrapHtml(markdown, stats);
      await atomicWrite(path.join(ctx.config.root, 'REPORT.html'), html);
      ctx.log.info(`REPORT.html written (${ctx.app.registry.modules.length} modules, ${ctx.app.registry.features.length} features)`);
      return 0;
    }
    await atomicWrite(path.join(ctx.config.root, 'REPORT.md'), markdown);
    await ctx.app.bus.emit('report:after', { stats });
    ctx.log.info(`REPORT.md written (${ctx.app.registry.modules.length} modules, ${ctx.app.registry.features.length} features)`);
    return 0;
  },
};

function renderCoreSummary(r: {
  projectRoot: string;
  config: import('../types.js').ResolvedConfig;
  artifacts: Artifacts;
  log: import('../types.js').Logger;
  stats: { modules: number; features: number };
}): string {
  const lines: string[] = [];
  lines.push('# typescript-anything — proof report');
  lines.push('');
  lines.push(`- generated: ${nowIso()}`);
  lines.push(`- root: \`${r.projectRoot}\``);
  lines.push(`- engine: ${r.stats.modules} modules / ${r.stats.features} features`);
  const a = r.artifacts;
  if (a.analysis) {
    const files = (a.analysis as { files?: Record<string, number> }).files ?? {};
    lines.push(`- analysis: ${files.total ?? '?'} files (${files.javascript ?? 0} JS / ${files.typescript ?? 0} TS)`);
  }
  lines.push(`- recorded cases: ${a.cases?.length ?? 0}`);
  if (a.diff) {
    lines.push(`- **diff verdict: ${a.diff.divergent + a.diff.errors === 0 ? 'PARITY PROVEN' : `${a.diff.divergent} divergences`}** (${a.diff.equal}/${a.diff.total} equal)`);
  }
  if (a.gate) {
    lines.push(`- gate: ${a.gate.passed ? 'PASSED' : 'FAILED'} (${a.gate.checks.length} checks)`);
  }
  if (a.bench && typeof (a.bench as { speedup?: number }).speedup === 'number') {
    lines.push(`- bench speedup: ${(a.bench as { speedup: number }).speedup}x`);
  }
  if (a.fuzz) {
    lines.push(`- fuzz: ${(a.fuzz as { inputs?: number }).inputs ?? 0} adversarial inputs, ${(a.fuzz as { threw?: number }).threw ?? 0} threw`);
  }
  return lines.join('\n');
}

function wrapHtml(markdown: string, stats: { modules: number; features: number }): string {
  const body = markdown
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^### (.*)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*)$/gm, '<h1>$1</h1>')
    .replace(/^---$/gm, '<hr/>')
    .replace(/^- (.*)$/gm, '<li>$1</li>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .split('\n').map((l) => (l.trim().startsWith('<') ? l : `<p>${l}</p>`)).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>typescript-anything report</title>
<style>body{font:16px/1.6 -apple-system,Segoe UI,Roboto,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}h1{border-bottom:3px solid #3178c6;padding-bottom:.3rem}code{background:#f4f4f4;padding:.1rem .3rem;border-radius:3px}hr{border:none;border-top:1px solid #ddd;margin:1.5rem 0}li{margin:.2rem 0}</style>
</head><body>${body}<footer><p><em>typescript-anything — ${stats.modules} modules, ${stats.features} features</em></p></footer></body></html>`;
}

export { renderCoreSummary };
