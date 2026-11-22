import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function positiveNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

interface ManifestEntry {
  src: string;
  out: string;
  bytes?: number;
}

/** Manifest entries carrying src/out paths; null when no port manifest exists. */
function manifestEntries(ctx: GateContext): ManifestEntry[] | null {
  const man = ctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const out: ManifestEntry[] = [];
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.src === 'string' && typeof r.out === 'string') {
      out.push({ src: r.src, out: r.out, bytes: typeof r.bytes === 'number' ? r.bytes : undefined });
    }
  }
  return out;
}

const m: Module = {
  id: 'gate-size-ratio',
  name: 'Per-File Size Ratio Gate',
  category: 'gate',
  description: 'Per-ported-file size budget: every output must stay within the 3x source plus 50KB slack rule, with offenders listed individually.',
  keywords: ['size', 'budget', 'bloat', 'ratio'],
  features: [
    { id: 'gate-size-ratio:per-file-ratio', name: 'Per-file ratio', description: 'Each ported file is measured against its own source, not the aggregate, so one bloated file cannot hide in a healthy total.', kind: 'check' },
    { id: 'gate-size-ratio:three-x-rule', name: 'Three-x rule', description: 'Output bytes may be at most three times source bytes before slack applies.', kind: 'check' },
    { id: 'gate-size-ratio:slack-bytes', name: 'Slack bytes', description: 'A flat 50KB byte allowance (configurable via gate.sizeSlackBytes) absorbs fixed per-file overheads like headers and marker blocks.', kind: 'check' },
    { id: 'gate-size-ratio:offender-list', name: 'Offender list', description: 'Every violating file is listed with source bytes, output bytes, and the measured ratio.', kind: 'check' },
  ],
  register(ctx) {
    const perFileCheck: GateCheck = {
      id: 'gate-size-ratio:per-file',
      name: 'Per-file size ratio',
      severity: 'error',
      description: 'Flags ported files whose output exceeds factor times source plus slack bytes.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-size-ratio:per-file';
        try {
          const entries = manifestEntries(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'error', 'no port manifest — run ta port first (per-file-ratio needs src/out pairs)', []);
          }
          const factor = positiveNum(gctx.config.gate.sizeFactor, 3);
          const slack = positiveNum(gctx.config.gate.sizeSlackBytes, 50 * 1024);
          const offenders: string[] = [];
          const notes: string[] = [];
          let measured = 0;
          for (const e of entries) {
            const srcText = gctx.readFileText(e.src);
            const outBytes = e.bytes ?? gctx.readFileText(e.out)?.length;
            if (srcText === null || outBytes === undefined) {
              notes.push(`${e.out}: unreadable pair (src ${srcText === null ? 'missing' : 'ok'}) — not measured`);
              continue;
            }
            measured++;
            const srcBytes = Math.max(srcText.length, 1);
            const budget = factor * srcBytes + slack;
            if (outBytes > budget) {
              offenders.push(`${e.out}: src ${srcText.length}B out ${outBytes}B ratio ${(outBytes / srcBytes).toFixed(1)}x — exceeds ${factor}x + ${slack}B slack`);
            }
          }
          if (offenders.length > 0) {
            return res(id, 'fail', 'error', `${offenders.length} of ${measured} measured files violate the ${factor}x+${slack}B rule (offender-list)`, offenders.slice(0, 10));
          }
          return res(id, 'pass', 'error', `${measured} files within ${factor}x+${slack}B per-file budget`, notes.slice(0, 5));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const aggregateCheck: GateCheck = {
      id: 'gate-size-ratio:aggregate',
      name: 'Aggregate ratio report',
      severity: 'warn',
      description: 'Reports the aggregate output-to-source ratio and the worst individual ratios for trend watching.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-size-ratio:aggregate';
        try {
          const entries = manifestEntries(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'warn', 'no port manifest — aggregate ratio skipped', []);
          }
          let srcTotal = 0;
          let outTotal = 0;
          const ratios: Array<{ out: string; ratio: number }> = [];
          for (const e of entries) {
            const srcText = gctx.readFileText(e.src);
            const outBytes = e.bytes ?? gctx.readFileText(e.out)?.length;
            if (srcText === null || outBytes === undefined) continue;
            srcTotal += srcText.length;
            outTotal += outBytes;
            ratios.push({ out: e.out, ratio: outBytes / Math.max(srcText.length, 1) });
          }
          if (ratios.length === 0) {
            return res(id, 'skip', 'warn', 'manifest entries unreadable — aggregate ratio skipped', []);
          }
          ratios.sort((a, b) => b.ratio - a.ratio);
          const aggregate = outTotal / Math.max(srcTotal, 1);
          const details = ratios.slice(0, 3).map((r) => `worst: ${r.out} at ${r.ratio.toFixed(2)}x`);
          return res(id, 'pass', 'warn', `aggregate ${outTotal}B out vs ${srcTotal}B src — ${aggregate.toFixed(2)}x across ${ratios.length} files (three-x-rule headroom)`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(perFileCheck);
    ctx.registerCheck(aggregateCheck);
  },
};

export default m;
