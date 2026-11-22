import type { Module, PortTransform } from '../../types.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-ignore-budget — scans the source for @ts-ignore /
 * @ts-expect-error / eslint-disable lines, counts them, and appends a
 * marker block with a budget verdict: at most 3 suppressions are
 * tolerated, and every suppression must carry a paired `// reason:`
 * comment (same line, line before, or line after) or it is flagged.
 */
const MARKER_ID = 'port-ignore-budget:budget';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

const BUDGET = 3;

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Suppression budget audit',
  description:
    'Counts @ts-ignore / @ts-expect-error / eslint-disable lines and appends a marker block with the budget verdict and a list of suppressions missing a paired reason comment.',
  transform(source) {
    const lines = source.split('\n');
    let tsIgnore = 0;
    let tsExpect = 0;
    let eslint = 0;
    const flagged: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i] ?? '';
      let kind: string | null = null;
      if (/@ts-ignore\b/.test(l)) { kind = '@ts-ignore'; tsIgnore++; }
      else if (/@ts-expect-error\b/.test(l)) { kind = '@ts-expect-error'; tsExpect++; }
      else if (/eslint-disable/.test(l)) { kind = 'eslint-disable'; eslint++; }
      if (kind === null) continue;
      const prev = lines[i - 1] ?? '';
      const next = lines[i + 1] ?? '';
      const hasReason = [l, prev, next].some((n) => /(^|[\s({\[,;:])reason\s*:/i.test(n));
      if (!hasReason) {
        flagged.push(`line ${i + 1}: ${kind} without a paired 'reason:' comment (checked same/previous/next line)`);
      }
    }
    const total = tsIgnore + tsExpect + eslint;
    const verdict = total <= BUDGET
      ? `within budget (<=${BUDGET} tolerated, total ${total})`
      : `EXCEEDED — ${total} suppression line(s) over the tolerated ${BUDGET}`;
    const out: string[] = [
      `/** suppression budget audit — @ts-ignore, @ts-expect-error, eslint-disable lines counted; each requires a paired 'reason:' comment */`,
      `// @ts-ignore=${tsIgnore} @ts-expect-error=${tsExpect} eslint-disable=${eslint} total=${total}`,
      `// budget verdict: ${verdict}`,
    ];
    if (flagged.length) {
      out.push(`// missing reasons: ${flagged.length}`);
      for (const f of flagged.slice(0, 20)) out.push(`//   ${f}`);
    } else if (total > 0) {
      out.push('// all suppression lines carry a paired reason comment (reason-pairing ok)');
    } else {
      out.push('// clean: no suppression directives found in this file');
    }
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-ignore-budget',
  name: 'Ignore Budget',
  category: 'port',
  description:
    'Scans the source for @ts-ignore, @ts-expect-error, and eslint-disable lines, counts them, verifies each has a paired reason comment, and appends a budget verdict marker block.',
  keywords: ['ts-ignore', 'ts-expect-error', 'eslint-disable', 'budget', 'port'],
  features: [
    { id: 'port-ignore-budget:ts-ignore-count', name: 'ts-ignore count', description: 'Every line containing a @ts-ignore directive is counted and attributed with its 1-based line number.', kind: 'detector' },
    { id: 'port-ignore-budget:expect-error-count', name: 'expect-error count', description: '@ts-expect-error directives are counted separately so stale expectations stay visible in the report.', kind: 'detector' },
    { id: 'port-ignore-budget:reason-pairing', name: 'Reason pairing', description: 'Each suppression must have a `reason:` comment on the same line, the line before, or the line after; missing pairs are listed with line numbers.', kind: 'check' },
    { id: 'port-ignore-budget:budget-verdict', name: 'Budget verdict', description: 'A total of more than three suppression lines marks the file as over budget; clean files get an explicit clean verdict.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
