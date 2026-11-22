import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ModuleContext, ReportContext, ReporterSection } from '../../types.js';

/**
 * ci-sarif-upload — a report section that turns gate/diff artifacts into
 * code-scanning plumbing: it writes <artifactsDir>/sarif-upload.json
 * (SARIF 2.1.0, error/warning levels only — note-level skips are filtered
 * out), renders the exact GitHub upload step, and annotates the report with
 * per-check workflow-command samples. The bus subscription captures every
 * `ta ci` summary for the annotations block.
 */

type GateSnapshot = { passed: boolean; checks: number; seenAt: string };

function slug(raw: string): string {
  const s = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s || 'check';
}

function annEscape(s: string): string {
  return s.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A').replaceAll(':', '%3A');
}

const m: Module = {
  id: 'ci-sarif-upload',
  name: 'SARIF Upload',
  category: 'ci',
  description: 'A report section that emits <artifactsDir>/sarif-upload.json from gate/diff artifacts, filters note-level results, and renders the code-scanning upload step with annotations.',
  keywords: ['sarif', 'code-scanning', 'upload', 'annotations', 'github'],
  features: [
    { id: 'ci-sarif-upload:sarif-emit', name: 'SARIF emit', description: 'Writes <artifactsDir>/sarif-upload.json — a SARIF 2.1.0 log with one run, tool.driver rules deduplicated by ruleId, and results mapped from failing checks and divergent replay cases.', kind: 'report' },
    { id: 'ci-sarif-upload:upload-hint', name: 'Upload hint', description: 'Renders the exact code-scanning step — github/codeql-action/upload-sarif@v3 with sarif_file pointed at the emitted artifact — ready to paste into a workflow.', kind: 'report' },
    { id: 'ci-sarif-upload:level-filters', name: 'Level filters', description: 'Only error/warning results reach the upload: skip-status checks map to SARIF note level and are filtered out; check severity drives error vs warning.', kind: 'policy' },
    { id: 'ci-sarif-upload:annotations', name: 'Annotations', description: 'Renders per-check ::error/::warning workflow-command samples for the top failing checks plus counts, and shows the last `ta ci` gate snapshot captured from the ci:summary bus event.', kind: 'report' },
  ],
  register(ctx: ModuleContext) {
    const store = ctx.store;
    ctx.on('ci:summary', (payload: unknown) => {
      try {
        if (typeof payload === 'object' && payload !== null && 'passed' in payload) {
          const rep = payload as { passed?: unknown; checks?: unknown };
          store.set('ci-sarif-upload:last-gate', {
            passed: rep.passed === true,
            checks: Array.isArray(rep.checks) ? rep.checks.length : 0,
            seenAt: new Date().toISOString(),
          });
        }
      } catch {
        /* subscribers never throw */
      }
    });
    const section: ReporterSection = {
      id: 'ci-sarif-upload:section',
      title: 'SARIF Upload',
      order: 670,
      description: 'Code-scanning SARIF plumbing: emit, filter, upload hint, and annotations.',
      render: async (rctx: ReportContext): Promise<string> => {
        const lines: string[] = [];
        try {
          const failing = (rctx.artifacts.gate?.checks ?? []).filter((c) => c.status !== 'pass');
          const errors = failing.filter((c) => c.status === 'fail' && c.severity === 'error');
          const warnings = failing.filter((c) => c.status === 'fail' || c.status === 'warn');
          const skipped = failing.filter((c) => c.status === 'skip');
          const divergent = (rctx.artifacts.diff?.cases ?? []).filter((c) => c.status !== 'equal');
          const results: Array<Record<string, unknown>> = [];
          const rules = new Set<string>();
          for (const c of [...errors, ...warnings]) {
            const ruleId = `ta-gate/${slug(c.check)}`;
            rules.add(ruleId);
            results.push({ ruleId, level: c.severity === 'error' ? 'error' : 'warning', message: { text: c.summary } });
          }
          for (const c of divergent) {
            const ruleId = `ta-diff/${c.status}`;
            rules.add(ruleId);
            results.push({ ruleId, level: 'error', message: { text: `case ${c.id} (unit '${c.unit}') ${c.status}${c.reason ? `: ${c.reason}` : ''}` } });
          }
          const sarif = {
            version: '2.1.0',
            $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
            runs: [{ tool: { driver: { name: 'typescript-anything', rules: [...rules].map((r) => ({ id: r })) } }, results }],
          };
          const artDir = path.isAbsolute(rctx.config.artifactsDir) ? rctx.config.artifactsDir : path.join(rctx.projectRoot, rctx.config.artifactsDir);
          await fsp.mkdir(artDir, { recursive: true });
          const out = path.join(artDir, 'sarif-upload.json');
          await fsp.writeFile(out, JSON.stringify(sarif, null, 2) + '\n', 'utf8');
          const relOut = path.relative(rctx.projectRoot, out).replaceAll('\\', '/');
          let snapshot = 'no `ta ci` summary captured yet';
          try {
            const snap = store.get<GateSnapshot>('ci-sarif-upload:last-gate');
            if (snap) snapshot = `${snap.passed ? 'passed' : 'FAILED'}, ${snap.checks} checks (seen ${snap.seenAt})`;
          } catch {
            /* store read failure — the artifact counts carry the section */
          }
          lines.push(
            '### SARIF upload',
            '',
            `- results: ${errors.length} error / ${warnings.length} warning / ${divergent.length} replay divergences — ${skipped.length} note-level (skip) result${skipped.length === 1 ? '' : 's'} filtered out of the upload`,
            `- sarif file: \`${relOut}\` (SARIF 2.1.0, ${rules.size} unique rule id${rules.size === 1 ? '' : 's'}, ${results.length} result${results.length === 1 ? '' : 's'})`,
            `- last \`ta ci\` gate: ${snapshot}`,
            '',
            'Upload step (paste into the workflow):',
            '',
            '```yaml',
            '      - uses: github/codeql-action/upload-sarif@v3',
            '        with:',
            `          sarif_file: ${relOut}`,
            '```',
            '',
            'Annotations (workflow-command samples for the top failing checks):',
          );
          const annotatable = [...errors, ...warnings].slice(0, 5);
          if (annotatable.length === 0) lines.push('- (no failing checks to annotate — the upload will be empty but valid)');
          for (const c of annotatable) {
            lines.push(`- \`::${c.severity === 'error' ? 'error' : 'warning'} title=${JSON.stringify(c.check)}::${annEscape(c.summary)}\``);
          }
          return lines.join('\n');
        } catch (err) {
          return ['### SARIF upload', '', `> sarif emit failed: ${err instanceof Error ? err.message : String(err)} — run \`ta gate\` and \`ta diff\` first so the artifacts exist`].join('\n');
        }
      },
    };
    ctx.registerReporter(section);
  },
};

export default m;
