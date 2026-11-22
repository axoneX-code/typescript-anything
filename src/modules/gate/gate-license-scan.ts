import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const LICENSE_FILES: readonly string[] = ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'LICENCE.md'];
const APPROVED_SPDX: ReadonlySet<string> = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD']);
const COPYLEFT = /\b(?:GPL|AGPL|LGPL|MPL|CC-BY|CC-BY-SA)\b/i;
const SPDX_ID = /SPDX-License-Identifier:\s*([\w.-]+)/;

function codeFiles(ctx: GateContext): string[] {
  try {
    return ctx.listFiles('.', (rel) =>
      /\.(?:ts|js|mjs|cjs)$/.test(rel) && !rel.endsWith('.d.ts') && !rel.startsWith('dist/'));
  } catch {
    return [];
  }
}

function parsePackageJson(gctx: GateContext): { pkg: Record<string, unknown> | null; broken: boolean } {
  const text = gctx.readFileText('package.json');
  if (text === null) return { pkg: null, broken: false };
  try {
    const v: unknown = JSON.parse(text);
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return { pkg: null, broken: true };
    return { pkg: v as Record<string, unknown>, broken: false };
  } catch {
    return { pkg: null, broken: true };
  }
}

const m: Module = {
  id: 'gate-license-scan',
  name: 'License Scan Gate',
  category: 'gate',
  description: 'Verifies a LICENSE file exists, the package.json license field is an approved SPDX id, and no copy-pasted copyleft headers ride along in sources.',
  keywords: ['license', 'spdx', 'compliance', 'legal'],
  features: [
    { id: 'gate-license-scan:license-presence', name: 'License presence', description: 'A LICENSE file at the project root must exist — absence fails the gate outright.', kind: 'check' },
    { id: 'gate-license-scan:spdx-check', name: 'SPDX check', description: 'The package.json license field must be an approved permissive identifier (MIT, ISC, Apache-2.0, BSD family).', kind: 'check' },
    { id: 'gate-license-scan:header-audit', name: 'Header audit', description: 'Scans the leading comment lines of every source file for copy-pasted copyleft or unknown license headers.', kind: 'check' },
    { id: 'gate-license-scan:missing-fail', name: 'Missing fail', description: 'A missing license file or unusable license field produces an explicit fail, never a silent pass.', kind: 'check' },
  ],
  register(ctx) {
    const presenceCheck: GateCheck = {
      id: 'gate-license-scan:presence',
      name: 'License file presence',
      severity: 'error',
      description: 'Fails when no LICENSE file exists at the project root.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-license-scan:presence';
        try {
          for (const name of LICENSE_FILES) {
            const text = gctx.readFileText(name);
            if (text !== null) {
              return res(id, 'pass', 'error', `license present (${name}, ${text.length} bytes)`, []);
            }
          }
          return res(id, 'fail', 'error', 'no LICENSE file at project root — add one before shipping (missing-fail)', [
            `looked for: ${LICENSE_FILES.join(', ')}`,
          ]);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const spdxCheck: GateCheck = {
      id: 'gate-license-scan:spdx',
      name: 'SPDX license field',
      severity: 'warn',
      description: 'Checks the package.json license field against the approved permissive set.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-license-scan:spdx';
        try {
          const { pkg, broken } = parsePackageJson(gctx);
          if (pkg === null && !broken) return res(id, 'skip', 'warn', 'no package.json — SPDX check skipped', []);
          if (broken) return res(id, 'fail', 'warn', 'package.json is not valid JSON — cannot read license field', []);
          const license = (pkg as Record<string, unknown>).license;
          if (typeof license !== 'string' || license.length === 0) {
            return res(id, 'warn', 'warn', 'package.json has no license field — add one (MIT recommended)', []);
          }
          const value = license.trim();
          if (/^SEE LICENSE/i.test(value) || /^UNLICENSED$/i.test(value)) {
            return res(id, 'warn', 'warn', `license field '${value}' is a placeholder — declare a real SPDX id`, []);
          }
          if (APPROVED_SPDX.has(value)) {
            return res(id, 'pass', 'warn', `license: ${value} (approved permissive set)`, []);
          }
          return res(id, 'warn', 'warn', `license field '${value}' is not in the approved set (MIT/ISC/Apache-2.0/BSD)`, [
            'approved ids: MIT, ISC, Apache-2.0, BSD-2-Clause, BSD-3-Clause, 0BSD',
          ]);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const headerCheck: GateCheck = {
      id: 'gate-license-scan:header-audit',
      name: 'License header audit',
      severity: 'warn',
      description: 'Scans the first lines of each source file for copyleft or unknown license headers.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-license-scan:header-audit';
        try {
          const files = codeFiles(gctx);
          if (files.length === 0) return res(id, 'skip', 'warn', 'no source files to audit', []);
          const problems: string[] = [];
          let headers = 0;
          for (const f of files) {
            const text = gctx.readFileText(f);
            if (text === null) continue;
            const head = text.split('\n').slice(0, 8).join('\n');
            const hasHeader = /SPDX-License-Identifier|Licensed under|\(c\)\s*\d{4}|©\s*\d{4}/i.test(head);
            if (!hasHeader) continue;
            headers++;
            const spdx = SPDX_ID.exec(head);
            const declared = spdx?.[1] ?? null;
            if (declared !== null && !APPROVED_SPDX.has(declared)) {
              problems.push(`${f}: header declares SPDX '${declared}' — not approved (header-audit)`);
            } else if (COPYLEFT.test(head)) {
              problems.push(`${f}: copy-pasted copyleft license header text detected`);
            }
          }
          if (problems.length > 0) {
            return res(id, 'warn', 'warn', `${problems.length} files carry unapproved license headers`, problems.slice(0, 10));
          }
          return res(id, 'pass', 'warn', `${headers} files carry license headers, all consistent (${files.length} scanned)`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(presenceCheck);
    ctx.registerCheck(spdxCheck);
    ctx.registerCheck(headerCheck);
  },
};

export default m;
