import { promises as fsp } from 'node:fs';
import type { Dirent } from 'node:fs';
import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * ai-port-suggest — `ta suggest` ranks units by porting priority. Risk comes
 * from recorded error ratios and thin evidence, effort from the defining
 * file's LOC, dependency order from import fan-in over the JS sources; the
 * merged pick list (top first) is written to .ta/port-suggest.json.
 */

interface UnitStat { unit: string; cases: number; errors: number }
interface FileScan { rel: string; loc: number; imports: Set<string>; defines: Set<string> }
interface Suggestion { unit: string; risk: number; effort: number; benefit: number; priority: number; file: string | null; fanIn: number; rationale: string }

const MAX_FILES = 300;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function readUnitStats(artifactsDir: string): Promise<UnitStat[]> {
  let text = '';
  try {
    text = await fsp.readFile(path.join(artifactsDir, 'cases.jsonl'), 'utf8');
  } catch {
    return [];
  }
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
      // malformed rows are skipped
    }
  }
  return [...map.values()];
}

/** Walk JS sources (bounded) collecting LOC, import targets, and definitions. */
async function scanSources(root: string): Promise<FileScan[]> {
  const out: FileScan[] = [];
  let names: Dirent[];
  try {
    names = await fsp.readdir(root, { recursive: true, withFileTypes: true }) as Dirent[];
  } catch {
    return out;
  }
  for (const ent of names) {
    if (!ent.isFile() || out.length >= MAX_FILES) continue;
    const rel = path.join(ent.parentPath ?? ent.path, ent.name);
    if (rel.split(path.sep).includes('node_modules')) continue;
    if (!/\.[cm]?js$/.test(rel)) continue;
    let text: string;
    try {
      text = await fsp.readFile(path.join(root, rel), 'utf8');
    } catch {
      continue;
    }
    const imports = new Set<string>();
    for (const mm of text.matchAll(/(?:require\(|from\s+)['"]([^'"]+)['"]/g)) {
      const spec = mm[1] ?? '';
      if (spec.startsWith('.')) imports.add(path.normalize(path.join(path.dirname(rel), spec)));
    }
    const defines = new Set<string>();
    for (const dm of text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) defines.add(dm[1] ?? '');
    for (const dm of text.matchAll(/(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\(|function)/g)) defines.add(dm[1] ?? '');
    out.push({ rel, loc: text.split('\n').length, imports, defines });
  }
  return out;
}

/** risk: 0..100 — error-heavy and thin evidence raise it. */
function riskScore(s: UnitStat): number {
  const errorRatio = s.cases > 0 ? s.errors / s.cases : 1;
  const thin = s.cases < 3 ? 25 : 0;
  return Math.round(Math.min(100, errorRatio * 55 + thin));
}

/** effort: 0..100 — LOC of the defining file dominates. */
function effortScore(loc: number | null): number {
  if (loc === null) return 40;
  return Math.round(Math.min(100, loc / 12));
}

const suggestCommand: CommandSpec = {
  name: 'suggest',
  summary: 'Rank units by porting priority (risk / benefit / effort / dep order) from recorded evidence and source scans.',
  description:
    'Scores every recorded unit: risk from error ratio and thin evidence, effort from the defining file LOC, benefit from case volume and import fan-in, and dependency order (highest fan-in first). The pick list is written to .ta/port-suggest.json.',
  usage: 'ta suggest [--top <n>] [--unit <name>]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const stats = await readUnitStats(ctx.config.artifactsDir);
    if (stats.length === 0) {
      ctx.log.error(`no recorded cases under ${ctx.config.artifactsDir} — run \`ta record\` before asking for a port order`);
      return 2;
    }
    const files = await scanSources(ctx.config.entry);
    const byFile = new Map<string, FileScan>();
    for (const f of files) byFile.set(f.rel, f);
    // fan-in: how many files import the file that defines the unit
    const fanIn = new Map<string, number>();
    for (const f of files) {
      for (const target of f.imports) fanIn.set(target, (fanIn.get(target) ?? 0) + 1);
    }
    const unitFile = new Map<string, FileScan>();
    for (const s of stats) {
      const found = files.find((f) => f.defines.has(s.unit));
      if (found !== undefined) unitFile.set(s.unit, found);
    }
    const topFlag = Number(args.flags.top);
    const top = Number.isFinite(topFlag) && topFlag > 0 ? Math.min(Math.floor(topFlag), 50) : 15;
    const unitFilter = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;
    const picks: Suggestion[] = [];
    for (const s of stats) {
      if (unitFilter !== null && s.unit !== unitFilter) continue;
      const file = unitFile.get(s.unit) ?? null;
      const inDeg = file !== null ? fanIn.get(path.normalize(file.rel)) ?? 0 : 0;
      const risk = riskScore(s);
      const effort = effortScore(file !== null ? file.loc : null);
      const benefit = Math.round(Math.min(100, s.cases * 2 + inDeg * 8));
      const priority = benefit * 2 - effort + Math.round(risk / 2) + inDeg * 10;
      picks.push({
        unit: s.unit,
        risk,
        effort,
        benefit,
        priority,
        file: file !== null ? file.rel : null,
        fanIn: inDeg,
        rationale: `risk ${risk} (err ${s.errors}/${s.cases}) · effort ${effort} (${file !== null ? `${file.loc} loc` : 'file not found'}) · fan-in ${inDeg}`,
      });
    }
    picks.sort((a, b) => b.priority - a.priority || a.unit.localeCompare(b.unit));
    const shown = picks.slice(0, top);
    const doc = {
      generatedAt: new Date().toISOString(),
      scoredUnits: picks.length,
      filesScanned: files.length,
      ordering: 'priority = benefit*2 - effort + risk/2 + fanIn*10; dep order = highest fan-in first',
      picks: picks.map((p, i) => ({ rank: i + 1, ...p })),
    };
    const outFile = path.join(ctx.config.artifactsDir, 'port-suggest.json');
    await fsp.mkdir(ctx.config.artifactsDir, { recursive: true });
    await fsp.writeFile(outFile, JSON.stringify(doc, null, 2) + '\n', 'utf8');
    ctx.log.table(shown.map((p, i) => ({ rank: String(i + 1), unit: p.unit, priority: String(p.priority), fanIn: String(p.fanIn), file: p.file ?? '-' })));
    ctx.log.info(`suggest: ${picks.length} unit(s) scored from ${files.length} scanned file(s) -> ${outFile}`);
    return 0;
  },
};

const m: Module = {
  id: 'ai-port-suggest',
  name: 'Port Suggest',
  category: 'ai',
  description:
    'Ranks recorded units into a porting order: risk from error ratios, effort from the defining file LOC, dependency order from import fan-in, and a merged priority pick list.',
  keywords: ['suggest', 'rank', 'priority', 'porting', 'order', 'risk'],
  features: [
    { id: 'ai-port-suggest:risk-score', name: 'Risk score', description: 'Per-unit risk 0–100 from the recorded error ratio plus a thin-evidence penalty when fewer than 3 cases exist.', kind: 'utility' },
    { id: 'ai-port-suggest:effort-model', name: 'Effort model', description: 'Effort 0–100 from the LOC of the file that defines the unit (function/const arrow scan), with a fixed penalty when the defining file cannot be found.', kind: 'utility' },
    { id: 'ai-port-suggest:dep-order', name: 'Dep order', description: 'Import fan-in per defining file (relative require/import edges, bounded to 300 files) orders units so the most-imported code ports first.', kind: 'utility' },
    { id: 'ai-port-suggest:pick-list', name: 'Pick list', description: 'ta suggest writes the ranked pick list with per-unit rationale to .ta/port-suggest.json and prints the top N (--top, default 15).', kind: 'command' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(suggestCommand);
    } catch (err) {
      ctx.log.warn(`ai-port-suggest: command registration failed: ${String(err)}`);
    }
  },
};

export default m;
