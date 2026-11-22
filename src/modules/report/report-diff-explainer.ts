import type { Module, ReporterSection, CaseDiff } from '../../types.js';

interface DivergenceClass {
  label: string;
  sentence: string;
}

/** Reason-string heuristics over the real reason formats emitted by src/compare.ts and diff.ts. */
function classify(reason: string): DivergenceClass {
  const r = (reason || '').toLowerCase();
  if (r.startsWith('type ') || r.includes('kind mismatch')) {
    return { label: 'type mismatch', sentence: 'The port returned a different TYPE' };
  }
  if (r.includes('releps') || r.startsWith('number ')) {
    return { label: 'float drift', sentence: 'float drifted beyond tolerance' };
  }
  if (r.startsWith('error ') || r.includes('error mismatch') || r.includes('error identity')) {
    return { label: 'error identity', sentence: 'error identity changed' };
  }
  if (r.includes('threw')) {
    return { label: 'throw split', sentence: 'one side threw where the other returned a value' };
  }
  if (r.includes('nan')) {
    return { label: 'NaN identity', sentence: 'NaN was compared where exact mode requires NaN !== NaN' };
  }
  if (r.includes('-0') && r.includes('+0')) {
    return { label: 'signed zero', sentence: 'the sign of zero flipped between -0 and +0' };
  }
  if (r.startsWith('string ')) {
    return { label: 'text mismatch', sentence: 'string content differed (unicode form or bytes)' };
  }
  if (r.includes('length') || r.includes('size') || r.includes('cardinality') || r.includes('key count')) {
    return { label: 'shape size', sentence: 'a collection changed size (array/map/set/object keys)' };
  }
  if (r.includes('map key missing') || r.includes('missing key') || r.includes('hole')) {
    return { label: 'missing member', sentence: 'a key/element present on one side is missing on the other' };
  }
  if (r.startsWith('failed diff rule')) {
    return { label: 'tolerance rule', sentence: 'a registered tolerance rule rejected this pair' };
  }
  if (r.includes('timeout')) {
    return { label: 'timeout', sentence: 'the ported unit timed out during replay' };
  }
  return { label: 'output divergence', sentence: 'outputs diverged for reasons not yet classified' };
}

const explainer: ReporterSection = {
  id: 'diff-explainer',
  title: 'Diff explainer — human sentences',
  order: 300,
  description: 'Turns every divergence in .ta/diff.json into a plain-English sentence classified by reason-string heuristics, with the top 10 case ids attached.',
  render: (rctx): string => {
    const diff = rctx.artifacts.diff;
    if (!diff) {
      return '_No diff artifact yet — run `ta diff` to explain divergences here._';
    }
    const interesting: CaseDiff[] = (diff.cases ?? []).filter((c) => c.status === 'divergent' || c.status === 'error' || c.status === 'timeout');
    const lines: string[] = [];
    lines.push('### Diff explainer');
    lines.push('');
    if (!interesting.length) {
      lines.push(`All ${diff.total} replayed cases matched — nothing to explain. This is what a proven port looks like.`);
      return lines.join('\n');
    }

    const counts = new Map<string, number>();
    for (const c of interesting) {
      const cls = classify(c.reason ?? '');
      counts.set(cls.label, (counts.get(cls.label) ?? 0) + 1);
    }
    lines.push('#### Divergence classes');
    lines.push('');
    lines.push('| class | count | what it means |');
    lines.push('| --- | --- | --- |');
    const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    for (const [label, count] of ordered) {
      const cls = classify(
        interesting.find((c) => classify(c.reason ?? '').label === label)?.reason ?? '',
      );
      lines.push(`| ${label} | ${count} | ${cls.sentence} |`);
    }
    lines.push('');
    lines.push('#### Top 10 cases in plain English');
    lines.push('');
    const top = interesting.slice(0, 10);
    for (const c of top) {
      const cls = classify(c.reason ?? '');
      const where = c.path && c.path !== '$' ? ` at \`${c.path}\`` : '';
      const verdict =
        c.status === 'error'
          ? `the ported unit errored during replay (${c.reason ?? 'unknown error'})`
          : c.status === 'timeout'
            ? 'the ported unit timed out during replay'
            : `${cls.sentence}${where}`;
      lines.push(`- case \`${c.id}\` (unit \`${c.unit}\`): ${verdict}.`);
    }
    if (interesting.length > 10) {
      lines.push(`- … ${interesting.length - 10} more divergence(s) not listed — see .ta/diff.json for the full set.`);
    }
    lines.push('');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'report-diff-explainer',
  name: 'Diff Explainer',
  category: 'report',
  description: 'Renders every diff divergence as a human sentence (TYPE changed, float drifted, error identity changed, …) with the top 10 case ids in the proof report.',
  keywords: ['diff', 'explainer', 'english', 'divergence', 'report'],
  features: [
    { id: 'report-diff-explainer:reason-english', name: 'Reason to English', description: 'Each non-equal case becomes one plain-English sentence ("The port returned a different TYPE at $.x", "float drifted beyond tolerance", "error identity changed") suitable for direct human reading.', kind: 'report' },
    { id: 'report-diff-explainer:class-heuristics', name: 'Class heuristics', description: 'Divergence class is chosen by matching the real reason strings produced by compare.ts/diff.ts (type/number+relEps/error mismatch/threw/NaN/-0 vs +0/string/length/size/key count/timeout).', kind: 'detector' },
    { id: 'report-diff-explainer:top10-list', name: 'Top 10 list', description: 'At most ten explained cases are listed (with an overflow note) so the report stays readable on large failures; totals come from the class-count table above it.', kind: 'report' },
    { id: 'report-diff-explainer:case-ids', name: 'Case ids', description: 'Every sentence cites the stable case id and unit name so a reader can jump straight to the JSONL row in .ta/cases.jsonl.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(explainer);
  },
};

export default m;
