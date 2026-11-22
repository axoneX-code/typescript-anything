import type { CheckResult, GateContext, GateCheck, Module } from '../../types.js';

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Marker lines (CRLF-aware: a trailing carriage return is tolerated). */
const BEGIN_LINE = /^[ \t]*\/\/ >>> typescript-anything: ([a-z0-9:-]+) >>>[ \t]*\r?$/;
const END_LINE = /^[ \t]*\/\/ <<< typescript-anything: ([a-z0-9:-]+) <<<[ \t]*\r?$/;

interface PortedFile {
  src: string;
  out: string;
}

function manifestOutFiles(ctx: GateContext): PortedFile[] | null {
  const man = ctx.artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  if (!Array.isArray(files)) return null;
  const out: PortedFile[] = [];
  for (const f of files) {
    if (typeof f !== 'object' || f === null) continue;
    const r = f as Record<string, unknown>;
    if (typeof r.out === 'string') out.push({ src: typeof r.src === 'string' ? r.src : '', out: r.out });
  }
  return out;
}

interface FileMarkerAudit {
  file: string;
  issues: string[];
  blocks: number;
  completedIds: string[];
}

/** Line-by-line marker protocol re-parse with a nesting stack. */
function auditMarkers(file: string, text: string): FileMarkerAudit {
  const lines = text.split('\n');
  const stack: string[] = [];
  const issues: string[] = [];
  const completedIds: string[] = [];
  let blocks = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const b = BEGIN_LINE.exec(line);
    if (b !== null) {
      const id = b[1] ?? '';
      if (stack.includes(id)) {
        issues.push(`line ${i + 1}: nested begin of already-open id '${id}'`);
      } else {
        stack.push(id);
        blocks++;
      }
      continue;
    }
    const e = END_LINE.exec(line);
    if (e !== null) {
      const id = e[1] ?? '';
      const top = stack.length > 0 ? stack[stack.length - 1] : null;
      if (stack.length === 0) {
        issues.push(`line ${i + 1}: orphan end without begin '${id}'`);
      } else if (top === id) {
        stack.pop();
        completedIds.push(id);
      } else if (stack.includes(id)) {
        issues.push(`line ${i + 1}: end '${id}' closes out of order (top was '${top}')`);
        stack.splice(stack.lastIndexOf(id), 1);
        completedIds.push(id);
      } else {
        issues.push(`line ${i + 1}: orphan end without begin '${id}'`);
      }
    }
  }
  for (const id of stack) {
    issues.push(`unterminated begin '${id}' (no matching end line)`);
  }
  return { file, issues, blocks, completedIds };
}

const m: Module = {
  id: 'gate-marker-protocol',
  name: 'Marker Protocol Gate',
  category: 'gate',
  description: 'Re-parses every ported file for marker balance: orphan ends, unterminated begins, nested same-id blocks, and duplicated marker ids.',
  keywords: ['markers', 'integrity', 'porting', 'reversibility'],
  features: [
    { id: 'gate-marker-protocol:marker-balance', name: 'Marker balance', description: 'Every begin marker must pair with exactly one end marker, verified with a nesting stack.', kind: 'check' },
    { id: 'gate-marker-protocol:dup-ids', name: 'Duplicate ids', description: 'A marker id that opens two separate complete blocks in one file makes stripping ambiguous and is flagged.', kind: 'check' },
    { id: 'gate-marker-protocol:orphan-end', name: 'Orphan end', description: 'End markers without a preceding begin are reported with their exact line number.', kind: 'check' },
    { id: 'gate-marker-protocol:crlf-aware', name: 'CRLF-aware', description: 'Line matching tolerates carriage returns so Windows-authored ports audit identically.', kind: 'check' },
  ],
  register(ctx) {
    const balanceCheck: GateCheck = {
      id: 'gate-marker-protocol:balance',
      name: 'Marker balance audit',
      severity: 'error',
      description: 'Fails when any ported file has unbalanced, out-of-order, or nested markers.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-marker-protocol:balance';
        try {
          const entries = manifestOutFiles(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'error', 'no port manifest — marker protocol skipped', []);
          }
          const details: string[] = [];
          let blocks = 0;
          let broken = 0;
          for (const e of entries) {
            const text = gctx.readFileText(e.out);
            if (text === null) {
              details.push(`${e.out}: ported file missing on disk`);
              broken++;
              continue;
            }
            const audit = auditMarkers(e.out, text);
            blocks += audit.blocks;
            if (audit.issues.length > 0) {
              broken++;
              for (const issue of audit.issues.slice(0, 5)) details.push(`${e.out}: ${issue}`);
            }
          }
          if (broken > 0) {
            return res(id, 'fail', 'error', `marker balance broken in ${broken} of ${entries.length} ported files (marker-balance)`, details.slice(0, 12));
          }
          return res(id, 'pass', 'error', `${blocks} marker blocks balanced across ${entries.length} files (CRLF-aware, no orphan ends)`, []);
        } catch (err) {
          return res(id, 'fail', 'error', `internal error: ${errText(err)}`, []);
        }
      },
    };

    const dupCheck: GateCheck = {
      id: 'gate-marker-protocol:duplicates',
      name: 'Duplicate marker ids',
      severity: 'warn',
      description: 'Warns when the same marker id completes multiple blocks in one file.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-marker-protocol:duplicates';
        try {
          const entries = manifestOutFiles(gctx);
          if (entries === null || entries.length === 0) {
            return res(id, 'skip', 'warn', 'no port manifest — duplicate id check skipped', []);
          }
          const details: string[] = [];
          for (const e of entries) {
            const text = gctx.readFileText(e.out);
            if (text === null) continue;
            const audit = auditMarkers(e.out, text);
            const counts = new Map<string, number>();
            for (const markerId of audit.completedIds) {
              counts.set(markerId, (counts.get(markerId) ?? 0) + 1);
            }
            for (const [markerId, count] of counts) {
              if (count > 1) {
                details.push(`${e.out}: id '${markerId}' completes ${count} blocks — stripping becomes ambiguous (dup-ids)`);
              }
            }
          }
          if (details.length > 0) {
            return res(id, 'warn', 'warn', `${details.length} duplicated marker ids — re-port with unique ids`, details.slice(0, 10));
          }
          return res(id, 'pass', 'warn', 'no duplicated marker ids in ported files', []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };

    ctx.registerCheck(balanceCheck);
    ctx.registerCheck(dupCheck);
  },
};

export default m;
