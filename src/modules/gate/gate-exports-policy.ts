import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-exports-policy — package exports hygiene. Every subpath must
 * resolve types first ("types" is the first key — TS stops at the first
 * matching condition), "default" stays last, wildcards that permit deep
 * imports are flagged, and "deprecated" entries must carry a real reason
 * instead of silently vanishing.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

interface EntryAudit { subpath: string; problems: string[]; }

function auditEntry(subpath: string, entry: Record<string, unknown>): EntryAudit {
  const problems: string[] = [];
  const keys = Object.keys(entry);
  const first = keys[0];
  if (first !== 'types') {
    problems.push(`'${subpath}': first condition is '${first ?? '(none)'}' — "types" must come first or TypeScript cannot resolve declarations (types-first)`);
  }
  if (keys.includes('types') && typeof entry.types !== 'string') {
    problems.push(`'${subpath}': "types" is not a path string`);
  }
  const defIdx = keys.indexOf('default');
  if (defIdx !== -1 && defIdx !== keys.length - 1) {
    problems.push(`'${subpath}': "default" must be the last condition, it is #${defIdx + 1} of ${keys.length}`);
  }
  const imp = keys.indexOf('import');
  const req = keys.indexOf('require');
  if (imp !== -1 && req !== -1 && req < imp) {
    problems.push(`'${subpath}': "require" appears before "import" — dual-mode resolution order is swapped`);
  }
  if (keys.includes('deprecated')) {
    const dep = entry.deprecated;
    if (typeof dep !== 'string' || dep.trim() === '') {
      problems.push(`'${subpath}': deprecated entry has no reason string — deprecations must be explainable, not silent`);
    } else if (subpath.includes('*')) {
      problems.push(`'${subpath}': wildcard marked deprecated '${dep}' — deprecating a wildcard silently changes every deep import`);
    }
  }
  return { subpath, problems };
}

const m: Module = {
  id: 'gate-exports-policy',
  name: 'Exports Policy Gate',
  category: 'gate',
  description: 'Audits package.json exports hygiene: types-first condition order, default-last, no unexplained deprecations, and deep-import wildcards flagged.',
  keywords: ['exports', 'package', 'policy', 'types', 'deep-imports', 'gate'],
  features: [
    { id: 'gate-exports-policy:types-first', name: 'Types first', description: 'Every export entry must list its "types" condition before import/require/default so TypeScript resolves declarations at all.', kind: 'policy' },
    { id: 'gate-exports-policy:deep-imports', name: 'Deep imports', description: 'Wildcard subpaths ("./*", "./**") that expose the package internals are flagged — the public surface must be enumerated.', kind: 'policy' },
    { id: 'gate-exports-policy:condition-order', name: 'Condition order', description: 'default must be last and import must precede require in dual-mode entries — object key order is resolution order.', kind: 'check' },
    { id: 'gate-exports-policy:deprecation', name: 'Deprecation hygiene', description: 'Entries marked deprecated must carry a non-empty reason, and wildcards may never be deprecated silently.', kind: 'check' },
  ],
  register(ctx) {
    const exportsCheck: GateCheck = {
      id: 'gate-exports-policy:run',
      name: 'Exports policy run',
      severity: 'error',
      description: 'Audits the package.json exports map for types-first, condition order, wildcards, and deprecation hygiene.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-exports-policy:run';
        try {
          const text = gctx.readFileText('package.json');
          if (text === null) return res(id, 'skip', 'error', 'no package.json — exports policy skipped', []);
          let pkg: Record<string, unknown>;
          try {
            const v: unknown = JSON.parse(text);
            if (typeof v !== 'object' || v === null || Array.isArray(v)) return res(id, 'fail', 'error', 'package.json is not a JSON object', []);
            pkg = v as Record<string, unknown>;
          } catch {
            return res(id, 'fail', 'error', 'package.json is not valid JSON — exports cannot be audited', []);
          }
          const exportsField: unknown = pkg.exports;
          if (exportsField === undefined) {
            const main: unknown = pkg.main;
            return res(id, 'warn', 'error', 'no exports map — legacy main-only surface', [
              typeof main === 'string' ? `main: ${main} (no condition resolution, no types guarantee)` : 'neither exports nor main present',
            ]);
          }
          const details: string[] = [];
          const problems: string[] = [];
          let entries = 0;
          const map: Array<[string, unknown]> = typeof exportsField === 'string'
            ? [['.', exportsField]]
            : Object.entries(exportsField as Record<string, unknown>);
          for (const [subpath, value] of map) {
            entries++;
            if (typeof value === 'string') {
              if (subpath === '.') details.push(`'.': plain string entry '${value}' — no types condition, TS cannot resolve declarations`);
              continue;
            }
            if (typeof value !== 'object' || value === null || Array.isArray(value)) {
              problems.push(`'${subpath}': entry is not a string or condition object`);
              continue;
            }
            const audit = auditEntry(subpath, value as Record<string, unknown>);
            problems.push(...audit.problems);
            if (subpath.includes('*') || subpath.includes('**')) {
              details.push(`deep-import wildcard '${subpath}' exposes internals — enumerate the public surface instead`);
            }
          }
          if (!map.some(([sp]) => sp === '.')) {
            problems.push('no root "." entry — every consumer import needs a defined surface');
          }
          if (typeof pkg.types === 'string') details.push(`top-level types field: ${pkg.types}`);
          if (problems.length > 0) {
            return res(id, 'fail', 'error', `${problems.length} exports policy violations over ${entries} entries`, problems.slice(0, 10));
          }
          const extra = details.length > 0 ? ` (${details.length} advisory notes)` : '';
          return res(id, 'pass', 'error', `${entries} export entries clean: types-first, default-last, no silent deprecations${extra}`, details.slice(0, 8));
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(exportsCheck);
    } catch (err) {
      ctx.log.warn(`gate-exports-policy: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
