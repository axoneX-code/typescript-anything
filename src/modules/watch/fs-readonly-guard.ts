import path from 'node:path';
import { constants as fsConstants, promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { readJson } from '../../util.js';

/**
 * fs-readonly-guard — the `ta write-audit` command: pre-flight writability
 * probe with fs.access(dir, W_OK) over the project root, the .ta artifacts
 * dir, and every directory that would receive a port output (from
 * .ta/port-manifest.json). Unwritable paths get a remediation hint and the
 * audit exits nonzero before anything is written.
 */

type ProbeStatus = 'ok' | 'missing' | 'read-only';

async function probeWritable(dir: string): Promise<ProbeStatus> {
  let st;
  try { st = await fsp.stat(dir); } catch { return 'missing'; }
  if (!st.isDirectory()) return 'missing';
  try {
    await fsp.access(dir, fsConstants.W_OK);            // access-probe
    return 'ok';
  } catch { return 'read-only'; }
}

function remediation(dir: string, status: ProbeStatus): string {
  if (status === 'ok') return '';
  if (status === 'missing') return `mkdir -p ${dir}`;
  return `chmod u+w ${dir} (Windows: check the folder ACL)`;
}

const writeAuditCommand: CommandSpec = {
  name: 'write-audit',
  summary: 'Pre-flight probe: root, .ta, and every port output directory must be writable before the pipeline writes anything.',
  usage: 'ta write-audit',
  run: async (_args, ctx: CliContext) => {
    // dir-list: project root + artifacts dir + every manifest output dirname
    const dirs: string[] = [ctx.config.root, ctx.config.artifactsDir];
    const manifest = await readJson(path.join(ctx.config.artifactsDir, 'port-manifest.json'));
    const files = Array.isArray(manifest?.files) ? (manifest?.files as Array<{ out?: unknown }>) : [];
    for (const f of files) {
      if (f && typeof f === 'object' && typeof f.out === 'string' && f.out.length > 0) {
        const d = path.dirname(path.resolve(ctx.config.root, f.out));
        if (!dirs.includes(d)) dirs.push(d);
      }
    }

    const rows: Array<{ dir: string; status: ProbeStatus; hint: string }> = [];
    let bad = 0;
    for (const dir of dirs) {
      const status = await probeWritable(dir);
      const hint = remediation(dir, status);
      if (status !== 'ok') {
        bad++;
        ctx.log.warn(`not writable: ${dir} (${status}) — fix: ${hint}`);   // remediation-hint
      }
      rows.push({ dir, status, hint });
    }

    ctx.log.table(rows.map((r) => ({ dir: r.dir, status: r.status, hint: r.hint })));
    if (bad > 0) {
      ctx.log.error(`write pre-flight failed: ${bad}/${dirs.length} target dir(s) not writable — aborting before any write (preflight-exit)`);
      return 1;
    }
    ctx.log.info(`write pre-flight passed: ${dirs.length} dir(s) writable (${dirs.length > 2 ? 'root + .ta + port outputs' : 'root + .ta'})`);
    return 0;
  },
};

const m: Module = {
  id: 'fs-readonly-guard',
  name: 'Readonly Guard',
  category: 'watch',
  description: 'Pre-flight writability probe that fs.access-checks the root, the .ta dir, and every port output directory, reporting unwritable paths with remediation hints and a nonzero exit before any write.',
  keywords: ['readonly', 'writable', 'access', 'preflight', 'guard'],
  features: [
    { id: 'fs-readonly-guard:access-probe', name: 'Access probe', description: 'Each candidate directory is probed with fs.access(dir, W_OK) after an existence/stat check, distinguishing missing from read-only.', kind: 'command' },
    { id: 'fs-readonly-guard:dir-list', name: 'Directory list', description: 'The probe covers the project root, the artifacts dir, and the dirname of every output file listed in .ta/port-manifest.json.', kind: 'command' },
    { id: 'fs-readonly-guard:remediation-hint', name: 'Remediation hint', description: 'Every unwritable path is reported with a concrete fix: mkdir -p for missing, chmod u+w (or the Windows ACL note) for read-only.', kind: 'command' },
    { id: 'fs-readonly-guard:preflight-exit', name: 'Preflight exit', description: 'Any not-ok directory makes the command exit 1 before the pipeline writes anything; a fully writable tree exits 0.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(writeAuditCommand);
  },
};

export default m;
