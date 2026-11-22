import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function knob(raw: Record<string, unknown>, name: string, fallback: number): number {
  const v: unknown = raw[name];
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

/** Error-raising sites; regex literals are written so this module never flags itself. */
const THROW_NEW = /\bthrow\s+new\b/g;
const ASSERT_CALL = /(?<![.\w$])assert\s*\(/g;

interface ManifestEntry {
  out: string;
}

function manifestOutFiles(ctx: GateContext): ManifestEntry[] | null {
  const man = ctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const out: ManifestEntry[] = [];
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.out === 'string') out.push({ out: r.out });
  }
  return out;
}

interface FileTally {
  file: string;
  throws: number;
  asserts: number;
  lines: number;
}

function scanFile(file: string, text: string): FileTally {
  const count = (re: RegExp): number => {
    re.lastIndex = 0;
    let n = 0;
    while (re.exec(text) !== null) n++;
    return n;
  };
  return {
    file,
    throws: count(THROW_NEW),
    asserts: count(ASSERT_CALL),
    lines: Math.max(1, text.split('\n').length),
  };
}

function portedTallies(gctx: GateContext): FileTally[] | null {
  const entries = manifestOutFiles(gctx);
  if (entries === null || entries.length === 0) return null;
  const tallies: FileTally[] = [];
  for (const e of entries) {
    const text = gctx.readFileText(e.out);
    if (text === null) continue;
    tallies.push(scanFile(e.out, text));
  }
  return tallies.length > 0 ? tallies : null;
}

const m: Module = {
  id: 'gate-throw-audit',
  name: 'Throw Audit Gate',
  category: 'gate',
  description: 'Counts error-raising sites in ported files as a review obligation: every raise site should be backed by a recorded error case before swap-in.',
  keywords: ['throw', 'assert', 'review', 'error-handling'],
  features: [
    { id: 'gate-throw-audit:throw-sites', name: 'Throw sites', description: 'Error construction sites in ported files are counted per file and in total.', kind: 'check' },
    { id: 'gate-throw-audit:assert-sites', name: 'Assert sites', description: 'Assertion calls (excluding member calls like console.assert) are counted alongside throws.', kind: 'check' },
    { id: 'gate-throw-audit:review-obligation', name: 'Review obligation', description: 'Findings are a review obligation, not a failure: each site needs a matching recorded error case.', kind: 'check' },
    { id: 'gate-throw-audit:density-warn', name: 'Density warn', description: 'Warns when any single ported file exceeds the sites-per-100-lines density budget (default 10).', kind: 'check' },
  ],
  register(ctx) {
    const sitesCheck: GateCheck = {
      id: 'gate-throw-audit:sites',
      name: 'Raise-site census',
      severity: 'warn',
      description: 'Counts error construction and assertion sites; warns beyond the configurable total budget (default 30).',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-throw-audit:sites';
        try {
          const tallies = portedTallies(gctx);
          if (tallies === null) {
            return res(id, 'skip', 'warn', 'no port manifest or ported files — throw audit skipped', []);
          }
          const max = knob(gctx.config.raw, 'throwSiteMax', 30);
          let throws = 0;
          let asserts = 0;
          const details: string[] = [];
          for (const t of tallies) {
            throws += t.throws;
            asserts += t.asserts;
            if (t.throws + t.asserts > 0) {
              details.push(`${t.file}: ${t.throws} throw sites, ${t.asserts} assert sites`);
            }
          }
          const total = throws + asserts;
          const obligation = 'review obligation: each raise site needs a matching recorded error case (not a gate failure)';
          if (total > max) {
            return res(id, 'warn', 'warn', `${total} raise sites exceed the review budget of ${max} — review before swap-in`, [obligation, ...details.slice(0, 10)]);
          }
          return res(id, 'pass', 'warn', `${total} raise sites (${throws} throw, ${asserts} assert) — within the review budget of ${max}`, [obligation, ...details.slice(0, 5)]);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const densityCheck: GateCheck = {
      id: 'gate-throw-audit:density',
      name: 'Raise-site density',
      severity: 'warn',
      description: 'Warns when a ported file concentrates more raise sites than the density budget per 100 lines.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-throw-audit:density';
        try {
          const tallies = portedTallies(gctx);
          if (tallies === null) {
            return res(id, 'skip', 'warn', 'no port manifest or ported files — density audit skipped', []);
          }
          const maxDensity = knob(gctx.config.raw, 'throwDensityMax', 10);
          const measured = tallies.map((t) => ({
            file: t.file,
            density: ((t.throws + t.asserts) * 100) / t.lines,
          }));
          measured.sort((a, b) => b.density - a.density);
          const hot = measured.filter((x) => x.density > maxDensity);
          if (hot.length > 0) {
            const details = hot.slice(0, 10).map((x) => `${x.file}: ${x.density.toFixed(1)} sites per 100 lines — split the error handling`);
            return res(id, 'warn', 'warn', `${hot.length} files exceed ${maxDensity} raise sites per 100 lines (density-warn)`, details);
          }
          const worst = measured[0];
          return res(id, 'pass', 'warn', `worst density ${worst !== undefined ? worst.density.toFixed(1) : '0'} sites per 100 lines across ${tallies.length} files`, worst !== undefined ? [`${worst.file} is the densest file`] : []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(sitesCheck);
    ctx.registerCheck(densityCheck);
  },
};

export default m;
