import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * docs-readme-score — a gate check that lints README.md completeness:
 * required sections (title, description, install, usage, license,
 * contributing), README badges, example code fences, and minimum length are
 * scored with weights into a 0-100 score with a pass/warn/fail verdict.
 */

interface Criterion {
  key: string;
  label: string;
  weight: number;
  ok: boolean;
  evidence: string;
}

function score(text: string): { criteria: Criterion[]; score: number } {
  const lines = text.split('\n');
  const headings = lines.filter((l) => /^#{1,6}\s+/.test(l)).map((l) => l.replace(/^#{1,6}\s+/, '').toLowerCase());
  const hasHeading = (needle: string): boolean => headings.some((h) => h.includes(needle));
  const fenceCount = (text.match(/^```/gm) ?? []).length;
  const badgeCount = (text.match(/!\[[^\]]*\]\([^)]+\)/g) ?? []).length;
  const firstPara = lines.slice(1).find((l) => l.trim() !== '') ?? '';

  const criteria: Criterion[] = [
    { key: 'title', label: 'title heading (# …)', weight: 10, ok: /^#\s+/.test(lines[0] ?? ''), evidence: (lines[0] ?? '').slice(0, 60) },
    { key: 'description', label: 'opening description paragraph', weight: 10, ok: firstPara.length >= 40, evidence: `${firstPara.length} chars` },
    { key: 'install', label: 'install section', weight: 15, ok: hasHeading('install'), evidence: headings.filter((h) => h.includes('install')).length > 0 ? 'found' : 'missing' },
    { key: 'usage', label: 'usage / quickstart section', weight: 15, ok: hasHeading('usage') || hasHeading('quickstart') || hasHeading('getting started'), evidence: headings.filter((h) => h.includes('usage') || h.includes('quickstart') || h.includes('getting started')).length > 0 ? 'found' : 'missing' },
    { key: 'examples', label: 'example code fences', weight: 15, ok: fenceCount >= 1, evidence: `${Math.floor(fenceCount / 2)} fenced block(s)` },
    { key: 'badges', label: 'README badges (image embeds)', weight: 10, ok: badgeCount >= 1, evidence: `${badgeCount} badge(s)` },
    { key: 'license', label: 'license section', weight: 10, ok: hasHeading('license'), evidence: hasHeading('license') ? 'found' : 'missing' },
    { key: 'contributing', label: 'contributing section or link', weight: 5, ok: hasHeading('contribut') || /contribut/i.test(text), evidence: hasHeading('contribut') || /contribut/i.test(text) ? 'found' : 'missing' },
    { key: 'length', label: 'minimum length (40 lines)', weight: 10, ok: lines.length >= 40, evidence: `${lines.length} lines` },
  ];
  const total = criteria.reduce((sum, c) => sum + (c.ok ? c.weight : 0), 0);
  return { criteria, score: total };
}

const m: Module = {
  id: 'docs-readme-score',
  name: 'Readme Score',
  category: 'docs',
  description: 'Lints README.md completeness in the gate: required sections, badges, and examples are weighted into a 0-100 score with pass/warn/fail thresholds and per-criterion details.',
  keywords: ['readme', 'lint', 'completeness', 'score', 'gate'],
  features: [
    { id: 'docs-readme-score:sections', name: 'Section checks', description: 'Checks for the title heading, an opening description paragraph, and install, usage/quickstart, license, and contributing sections (headings or links), each with evidence in the details.', kind: 'check' },
    { id: 'docs-readme-score:badges', name: 'Badge check', description: 'Counts image embeds (![alt](url)) in the README — endpoint-free local badges or hosted ones both count — and reports the count as evidence.', kind: 'check' },
    { id: 'docs-readme-score:examples', name: 'Example check', description: 'Counts fenced code blocks (paired ``` markers) so a README without a single runnable-looking example loses the examples weight.', kind: 'check' },
    { id: 'docs-readme-score:score', name: 'Weighted score', description: 'Nine weighted criteria sum to a 0-100 score: >= 80 passes, 50-79 warns, below 50 fails — severity warn, so the gate blocks only when configured to fail on it.', kind: 'check' },
  ],
  register(ctx) {
    const readmeCheck: GateCheck = {
      id: 'docs-readme-score:completeness',
      name: 'README completeness score',
      severity: 'warn',
      description: 'Scores README.md against a nine-criterion completeness rubric (sections, badges, examples, length) from 0 to 100.',
      run(gctx: GateContext): CheckResult {
        const id = 'docs-readme-score:completeness';
        try {
          const text = gctx.readFileText('README.md');
          if (text === null) {
            return { check: id, status: 'fail', severity: 'warn', summary: 'README.md not found — cannot score completeness', details: ['create a README.md at the project root and re-run ta gate'] };
          }
          const { criteria, score: sc } = score(text);
          const missing = criteria.filter((c) => !c.ok);
          const details = criteria.map((c) => `${c.ok ? '✓' : '✗'} ${c.label} — ${c.evidence} (${c.weight} pts)`);
          const status: CheckResult['status'] = sc >= 80 ? 'pass' : sc >= 50 ? 'warn' : 'fail';
          const summary = `README completeness ${sc}/100 (${missing.length} criteria unmet: ${missing.map((c) => c.key).join(', ') || 'none'})`;
          return { check: id, status, severity: 'warn', summary, details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try {
      ctx.registerCheck(readmeCheck);
    } catch {
      ctx.log.warn('docs-readme-score: check registration failed — skipping');
    }
  },
};

export default m;
