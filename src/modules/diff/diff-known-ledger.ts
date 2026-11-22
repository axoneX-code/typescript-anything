import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, Module, ModuleContext } from '../../types.js';

/**
 * Known-divergences ledger for `ta diff`.
 *
 * `ta known-diffs` manages .ta/known-diffs.json — a list of
 * { caseId, ruleId, reason, addedBy, addedAt } entries. `add` REQUIRES
 * --reason: a waiver without a written reason is an unreviewed divergence.
 *
 * During a diff run, a `diff:case` handler marks divergent cases whose caseId
 * is present in the ledger (waived) versus genuinely new divergences, and
 * `diff:after` writes the waiver tally to .ta/known-diffs-run.json so CI can
 * distinguish "known, accepted" from "new, investigate".
 *
 * Handlers never throw into the pipeline — every side effect is wrapped.
 */

interface LedgerEntry {
  caseId: string;
  ruleId: string;
  reason: string;
  addedBy: string;
  addedAt: string;
}

interface Ledger {
  version: number;
  entries: LedgerEntry[];
}

interface RunTally {
  divergent: number;
  waived: number;
  unknown: number;
}

function ledgerFile(artifactsDir: string): string {
  return path.join(artifactsDir, 'known-diffs.json');
}

async function readLedger(file: string): Promise<Ledger> {
  try {
    const raw = JSON.parse(await fsp.readFile(file, 'utf8')) as { entries?: LedgerEntry[] };
    const entries = Array.isArray(raw.entries)
      ? raw.entries.filter((e) => e && typeof e.caseId === 'string' && typeof e.reason === 'string')
      : [];
    return { version: 1, entries };
  } catch {
    return { version: 1, entries: [] };
  }
}

async function writeLedger(file: string, ledger: Ledger): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
}

const m: Module = {
  id: 'diff-known-ledger',
  name: 'Known-Diffs Ledger',
  category: 'diff',
  description: 'ta known-diffs: the known-divergences ledger (list/add/remove) with a REQUIRED reason field, plus waiver counting during diff runs.',
  keywords: ['ledger', 'known-diffs', 'waiver', 'baseline', 'command'],
  features: [
    { id: 'diff-known-ledger:ledger-add', name: 'Ledger add', description: 'ta known-diffs add --case <id> --reason <text> [--rule <id>] [--by <name>] upserts an entry (replace on duplicate caseId) into .ta/known-diffs.json.', kind: 'command' },
    { id: 'diff-known-ledger:ledger-list', name: 'Ledger list', description: 'ta known-diffs lists every entry with its caseId, ruleId, author, and truncated reason.', kind: 'command' },
    { id: 'diff-known-ledger:reason-required', name: 'Reason required', description: 'add exits with code 2 unless --reason is a non-empty string — a waiver without a reason is an unreviewed divergence.', kind: 'policy' },
    { id: 'diff-known-ledger:waiver-count', name: 'Waiver counting', description: 'diff:case marks divergent cases present in the ledger as waived; diff:after writes the waived/new tally to .ta/known-diffs-run.json.', kind: 'hook' },
  ],
  register(ctx: ModuleContext) {
    const file = ledgerFile(ctx.config.artifactsDir);
    const runFile = path.join(ctx.config.artifactsDir, 'known-diffs-run.json');
    const tally: RunTally = { divergent: 0, waived: 0, unknown: 0 };
    let ledgerIds: Set<string> | null = null;

    const cmd: CommandSpec = {
      name: 'known-diffs',
      summary: 'Manage the known-divergences ledger (.ta/known-diffs.json): list, add (reason REQUIRED), remove.',
      usage: 'ta known-diffs [list] | add --case <id> --reason <text> [--rule <id>] [--by <name>] | remove --case <id>',
      run: async (args, ctx2) => {
        const sub = (args.positionals[0] ?? 'list').toLowerCase();
        const ledger = await readLedger(file);
        if (sub === 'list') {
          ctx2.log.table(
            ledger.entries.map((e) => ({
              caseId: e.caseId,
              ruleId: e.ruleId,
              addedBy: e.addedBy,
              reason: e.reason.slice(0, 60),
            })),
          );
          ctx2.log.info(`${ledger.entries.length} known divergence(s) in ${file}`);
          return 0;
        }
        if (sub === 'add') {
          const caseId = typeof args.flags.case === 'string' ? String(args.flags.case).trim() : '';
          const reason = typeof args.flags.reason === 'string' ? String(args.flags.reason).trim() : '';
          if (!caseId) {
            ctx2.log.error('known-diffs add requires --case <caseId>');
            return 2;
          }
          if (!reason) {
            ctx2.log.error('known-diffs add REQUIRES --reason <text> — a waiver without a reason is an unreviewed divergence');
            return 2;
          }
          const ruleId = typeof args.flags.rule === 'string' && String(args.flags.rule).trim() ? String(args.flags.rule).trim() : 'manual';
          const addedBy = typeof args.flags.by === 'string' && String(args.flags.by).trim() ? String(args.flags.by).trim() : 'cli';
          const entry: LedgerEntry = { caseId, ruleId, reason, addedBy, addedAt: new Date().toISOString() };
          const existing = ledger.entries.findIndex((e) => e.caseId === caseId);
          if (existing >= 0) {
            ledger.entries[existing] = entry;
            ctx2.log.warn(`replaced existing ledger entry for ${caseId}`);
          } else {
            ledger.entries.push(entry);
          }
          await writeLedger(file, ledger);
          ledgerIds = null; // invalidate the cached id set for this run
          ctx2.log.info(`ledger: ${caseId} recorded (${ledger.entries.length} total)`);
          return 0;
        }
        if (sub === 'remove') {
          const caseId = typeof args.flags.case === 'string' ? String(args.flags.case).trim() : '';
          if (!caseId) {
            ctx2.log.error('known-diffs remove requires --case <caseId>');
            return 2;
          }
          const idx = ledger.entries.findIndex((e) => e.caseId === caseId);
          if (idx < 0) {
            ctx2.log.error(`no ledger entry for ${caseId}`);
            return 1;
          }
          ledger.entries.splice(idx, 1);
          await writeLedger(file, ledger);
          ledgerIds = null;
          ctx2.log.info(`ledger: ${caseId} removed (${ledger.entries.length} remain)`);
          return 0;
        }
        ctx2.log.error(`unknown subcommand '${sub}' — use list | add | remove`);
        return 2;
      },
    };
    ctx.registerCommand(cmd);

    ctx.on('diff:case', async (payload) => {
      try {
        const p = payload as { id?: string; unit?: string; status?: string };
        if (!p || p.status !== 'divergent' || typeof p.id !== 'string') return;
        tally.divergent++;
        if (!ledgerIds) {
          const ledger = await readLedger(file);
          ledgerIds = new Set(ledger.entries.map((e) => e.caseId));
        }
        if (ledgerIds.has(p.id)) {
          tally.waived++;
          ctx.log.info(`[diff-known-ledger] ${p.id} (${p.unit ?? '?'}) diverged but is a KNOWN divergence — waived`);
        } else {
          tally.unknown++;
        }
      } catch {
        // ledger IO problems must never break the diff pipeline
      }
    });

    ctx.on('diff:after', async (payload) => {
      try {
        const report = payload as { divergent?: number };
        const ledger = await readLedger(file);
        const out = {
          generatedAt: new Date().toISOString(),
          divergentTotal: typeof report?.divergent === 'number' ? report.divergent : tally.divergent,
          waived: tally.waived,
          newDivergences: tally.unknown,
          ledgerSize: ledger.entries.length,
        };
        await fsp.mkdir(path.dirname(runFile), { recursive: true });
        await fsp.writeFile(runFile, JSON.stringify(out, null, 2) + '\n', 'utf8');
        if (out.waived > 0 || out.newDivergences > 0) {
          ctx.log.info(
            `[diff-known-ledger] ${out.waived} divergence(s) matched the ledger, ${out.newDivergences} new — see ${runFile}`,
          );
        }
      } catch {
        // artifact write failure is non-fatal for the diff pipeline
      }
    });
  },
};

export default m;
