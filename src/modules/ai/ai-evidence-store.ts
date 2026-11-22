import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-evidence-store — `ta evidence` turns recorded artifacts into sha256-
 * addressed evidence records (rea-style): one per unit with a confidence
 * score, an authority level, and a limitations ledger. Records are written
 * to .ta/evidence.json; `--show <addr>` prints one record.
 */

interface UnitStat { unit: string; cases: number; errors: number }
interface DiffLite { total: number; divergent: number; errors: number; byUnit: Map<string, number> }
interface EvidenceRecord {
  addr: string;
  unit: string;
  authority: 'recorded';
  confidence: number;
  cases: number;
  errors: number;
  replayDivergent: number | null;
  limitations: string[];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readText(file: string): Promise<string | null> {
  try {
    return await fsp.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function readUnitStats(artifactsDir: string): Promise<UnitStat[]> {
  const text = await readText(path.join(artifactsDir, 'cases.jsonl'));
  if (text === null) return [];
  const map = new Map<string, UnitStat>();
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') continue;
    try {
      const row: unknown = JSON.parse(t);
      if (!isPlainObject(row) || typeof row['unit'] !== 'string') continue;
      const s = map.get(row['unit']) ?? { unit: row['unit'], cases: 0, errors: 0 };
      s.cases++;
      if (row['error'] !== undefined) s.errors++;
      map.set(row['unit'], s);
    } catch {
      // malformed rows cannot contribute evidence
    }
  }
  return [...map.values()];
}

async function readDiff(artifactsDir: string): Promise<DiffLite | null> {
  const text = await readText(path.join(artifactsDir, 'diff.json'));
  if (text === null) return null;
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(doc)) return null;
  const byUnit = new Map<string, number>();
  const casesRaw = Array.isArray(doc['cases']) ? doc['cases'] : [];
  for (const c of casesRaw) {
    if (!isPlainObject(c) || typeof c['unit'] !== 'string') continue;
    if (c['status'] === 'equal') continue;
    byUnit.set(c['unit'], (byUnit.get(c['unit']) ?? 0) + 1);
  }
  return {
    total: typeof doc['total'] === 'number' ? doc['total'] : casesRaw.length,
    divergent: typeof doc['divergent'] === 'number' ? doc['divergent'] : 0,
    errors: typeof doc['errors'] === 'number' ? doc['errors'] : 0,
    byUnit,
  };
}

/** sha256 content address over the canonical record identity. */
function address(unit: string, cases: number, errors: number): string {
  return `ev1-${createHash('sha256').update(JSON.stringify({ unit, cases, errors })).digest('hex').slice(0, 16)}`;
}

/** Confidence 0..1: case volume blended with replay cleanliness. */
function confidence(s: UnitStat, divergent: number | null): number {
  const volume = Math.min(1, s.cases / 10);
  const errorPenalty = s.cases > 0 ? (s.errors / s.cases) * 0.2 : 0;
  if (divergent === null) return Number(Math.max(0, volume * 0.6 - errorPenalty).toFixed(3));
  const clean = s.cases > 0 ? Math.max(0, 1 - divergent / s.cases) : 0;
  return Number(Math.max(0, volume * 0.6 + clean * 0.4 - errorPenalty).toFixed(3));
}

function limitationsFor(s: UnitStat, divergent: number | null): string[] {
  const out: string[] = [];
  if (divergent === null) out.push('no replay evidence — run `ta replay` and `ta diff` to bound this record');
  else if (divergent > 0) out.push(`${divergent} replay divergence(s) remain — confidence is bounded by them`);
  if (s.cases < 3) out.push('thin evidence: fewer than 3 recorded cases');
  if (s.errors > 0 && s.cases > 0 && s.errors / s.cases > 0.3) out.push(`error-heavy evidence: ${s.errors}/${s.cases} cases threw`);
  return out;
}

const evidenceCommand: CommandSpec = {
  name: 'evidence',
  summary: 'Build sha256-addressed evidence records with confidence, authority, and limitations from recorded artifacts.',
  description:
    'Reads .ta/cases.jsonl and .ta/diff.json and writes one evidence record per unit to .ta/evidence.json: content address (sha256 of the unit/case/error identity), confidence score, authority level (recorded — never inferred), and a limitations ledger. --show <addr> prints a single record.',
  usage: 'ta evidence [--show <addr>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const stats = await readUnitStats(ctx.config.artifactsDir);
    if (stats.length === 0) {
      ctx.log.error(`no recorded cases under ${ctx.config.artifactsDir} — run \`ta record\` before minting evidence`);
      return 2;
    }
    const diff = await readDiff(ctx.config.artifactsDir);
    const records: EvidenceRecord[] = [];
    for (const s of stats) {
      const divergent = diff !== null ? diff.byUnit.get(s.unit) ?? 0 : null;
      records.push({
        addr: address(s.unit, s.cases, s.errors),
        unit: s.unit,
        authority: 'recorded',
        confidence: confidence(s, divergent),
        cases: s.cases,
        errors: s.errors,
        replayDivergent: divergent,
        limitations: limitationsFor(s, divergent),
      });
    }
    const showFlag = typeof args.flags.show === 'string' ? String(args.flags.show) : null;
    if (showFlag !== null) {
      const hit = records.find((r) => r.addr === showFlag || showFlag.endsWith(r.addr));
      if (hit === undefined) {
        ctx.log.error(`no evidence record matches '${showFlag}' — list addresses with plain \`ta evidence\``);
        return 2;
      }
      ctx.log.info(JSON.stringify(hit, null, 2));
      return 0;
    }
    const ledger = records.flatMap((r) => r.limitations.map((l) => ({ addr: r.addr, limitation: l })));
    const doc = {
      generatedAt: new Date().toISOString(),
      records,
      ledger,
      totals: {
        records: records.length,
        replayed: diff !== null,
        lowConfidence: records.filter((r) => r.confidence < 0.3).length,
        limitations: ledger.length,
      },
    };
    const outFile = path.join(ctx.config.artifactsDir, 'evidence.json');
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    await fsp.writeFile(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    ctx.log.table(records.slice(0, 20).map((r) => ({ addr: r.addr, unit: r.unit, conf: String(r.confidence), limits: String(r.limitations.length) })));
    ctx.log.info(`evidence: ${records.length} record(s), ${ledger.length} limitation(s) ${diff !== null ? `(replay diff consulted)` : `(no replay evidence)`} -> ${outFile}`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-evidence-store',
  name: 'Evidence Store',
  category: 'ai',
  description:
    'Mints sha256-addressed evidence records per unit from recorded artifacts, each with a computed confidence, an explicit authority level, and a limitations ledger (ta evidence).',
  keywords: ['evidence', 'confidence', 'authority', 'sha256', 'ledger', 'rea'],
  features: [
    { id: 'ai-evidence-store:content-address', name: 'Content address', description: 'Each record is addressed as ev1-<sha256[:16]> over the canonical unit/case/error identity, so the same evidence always yields the same address.', kind: 'utility' },
    { id: 'ai-evidence-store:confidence', name: 'Confidence', description: 'Confidence 0–1 blends case volume with replay cleanliness and subtracts an error-ratio penalty; absent replay bounds it to the volume term.', kind: 'utility' },
    { id: 'ai-evidence-store:authority', name: 'Authority', description: 'Every record carries authority "recorded" — the store never mints inferred or assumed records, only runtime-observed ones.', kind: 'utility' },
    { id: 'ai-evidence-store:limitations-ledger', name: 'Limitations ledger', description: 'Missing replay evidence, remaining divergences, thin (<3 case) and error-heavy (>30% threw) evidence are recorded as ledger entries, never silently dropped.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(evidenceCommand);
    } catch (err) {
      ctx.log.warn(`ai-evidence-store: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
