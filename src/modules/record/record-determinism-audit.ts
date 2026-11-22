import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CommandSpec, Module, ResolvedConfig } from '../../types.js';

function artifactFile(config: ResolvedConfig, name: string): string {
  return path.join(config.artifactsDir, name);
}

async function readCaseRows(file: string): Promise<Array<Record<string, unknown>>> {
  let text: string;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return [];
  }
  const rows: Array<Record<string, unknown>> = [];
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    try {
      rows.push(JSON.parse(t) as Record<string, unknown>);
    } catch {
      // skip malformed lines
    }
  }
  return rows;
}

/** Stable JSON: sorted keys, array order, explicit NaN/±Infinity/-0 and bigint. */
function stableStringify(value: unknown, depth = 0): string {
  if (depth > 8) return '"<deep>"';
  if (value === null) return 'null';
  switch (typeof value) {
    case 'undefined':
      return '"undefined"';
    case 'number':
      if (Number.isNaN(value)) return '"NaN"';
      if (value === Infinity) return '"Infinity"';
      if (value === -Infinity) return '"-Infinity"';
      if (Object.is(value, -0)) return '"-0"';
      return String(value);
    case 'bigint':
      return `${value.toString()}n`;
    case 'boolean':
      return String(value);
    case 'string':
      return JSON.stringify(value);
    case 'symbol':
      return `"${String(value)}"`;
    case 'function':
      return '"<function>"';
    case 'object': {
      if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v, depth + 1)).join(',')}]`;
      if (value instanceof Date) return `"${value.toISOString()}"`;
      if (value instanceof Map) {
        const kv = [...value.entries()]
          .map(([k, v]) => `${stableStringify(k, depth + 1)}:${stableStringify(v, depth + 1)}`)
          .sort();
        return `map{${kv.join(',')}}`;
      }
      if (value instanceof Set) {
        return `set{${[...value.values()].map((v) => stableStringify(v, depth + 1)).sort().join(',')}}`;
      }
      const obj = value as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k], depth + 1)}`).join(',')}}`;
    }
    default:
      return '"<unknown>"';
  }
}

/** One observation of a unit call, reduced to a stable string ('#throw:'/'#timeout' on failure). */
async function callOnce(
  fn: (...a: unknown[]) => unknown,
  argsList: unknown[],
  timeoutMs: number,
): Promise<string> {
  let timedOut = false;
  let outerTimer: NodeJS.Timeout | undefined, raceTimer: NodeJS.Timeout | undefined;
  try {
    outerTimer = setTimeout(() => {
      timedOut = true;
    }, timeoutMs);
    let out = fn(...argsList);
    if (out !== null && out !== undefined && typeof (out as { then?: unknown })['then'] === 'function') {
      out = await Promise.race([
        out as Promise<unknown>,
        new Promise<never>((_, reject) => {
          raceTimer = setTimeout(() => {
            timedOut = true;
            reject(new Error('determinism-timeout'));
          }, timeoutMs);
        }),
      ]);
    }
    return stableStringify(out);
  } catch (err) {
    if (timedOut) return '#timeout';
    const e = err as { name?: string; message?: string };
    return `#throw:${String(e.name ?? 'Error')}:${String(e.message ?? '').slice(0, 120)}`;
  } finally {
    if (outerTimer) clearTimeout(outerTimer);
    if (raceTimer) clearTimeout(raceTimer);
  }
}

const determinismCommand: CommandSpec = {
  name: 'determinism',
  summary: 'Re-run recorded case inputs N times against --entry and report outputs that differ across runs.',
  description:
    'Decodes every recorded input, re-invokes the unit --runs times (2-9), compares stable stringifications, and writes divergent cases plus flaky units to .ta/determinism.json. Note: units run for their side effects of observation.',
  usage: 'ta determinism --entry <file> [--unit <name>] [--runs N] [--limit N] [--timeout ms] [--strict]',
  run: async (args, ctx) => {
    const entry = typeof args.flags.entry === 'string' ? args.flags.entry : null;
    if (!entry) {
      ctx.log.error('determinism requires --entry <file> (the ORIGINAL module)');
      return 2;
    }
    const casesFile = artifactFile(ctx.config, 'cases.jsonl');
    let rows = await readCaseRows(casesFile);
    if (!rows.length) {
      ctx.log.error(`no recorded cases in ${casesFile} — run 'ta record' first`);
      return 1;
    }
    const unitFilter = typeof args.flags.unit === 'string' ? String(args.flags.unit) : null;
    if (unitFilter) rows = rows.filter((r) => String(r['unit'] ?? '') === unitFilter);
    const runs = Math.min(9, Math.max(2, Number(args.flags.runs ?? 3) || 3));
    const limit = Math.min(2000, Math.max(1, Number(args.flags.limit ?? 200) || 200));
    const timeoutMs = Math.min(10000, Math.max(200, Number(args.flags.timeout ?? 2000) || 2000));
    const strict = args.flags.strict === true;
    let mod: Record<string, unknown>;
    try {
      mod = (await import(pathToFileURL(path.resolve(ctx.config.root, entry)).href)) as Record<string, unknown>;
    } catch (err) {
      ctx.log.error(`cannot import entry ${entry}: ${String(err)}`);
      return 1;
    }
    const divergent: Array<{ id: string; unit: string; runs: string[] }> = [];
    const perUnit = new Map<string, number>();
    let examined = 0;
    for (const row of rows) {
      if (examined >= limit) break;
      const unit = String(row['unit'] ?? '');
      const fn = mod[unit];
      if (typeof fn !== 'function') continue;
      examined++;
      const decoded = ctx.app.serializer.decode(row['input']);
      const spread = fn.length > 1 && Array.isArray(decoded);
      const argsList = spread ? [...(decoded as unknown[])] : [decoded];
      const unitFn = fn as (...a: unknown[]) => unknown;
      const variants: string[] = [];
      for (let i = 0; i < runs; i++) variants.push(await callOnce(unitFn, argsList, timeoutMs));
      if (new Set(variants).size > 1) {
        divergent.push({ id: String(row['id'] ?? ''), unit, runs: variants.map((v) => v.slice(0, 160)) });
        perUnit.set(unit, (perUnit.get(unit) ?? 0) + 1);
      }
    }
    const report = {
      generatedAt: new Date().toISOString(),
      entry,
      runs,
      timeoutMs,
      casesExamined: examined,
      divergentCount: divergent.length,
      flakyUnits: [...perUnit.entries()].map(([unit, count]) => ({ unit, divergentCases: count })),
      divergent: divergent.slice(0, 50),
    };
    const file = artifactFile(ctx.config, 'determinism.json');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, JSON.stringify(report, null, 2) + '\n', 'utf8');
    ctx.log.table([
      { metric: 'cases examined', value: String(examined) }, { metric: 'runs per case', value: String(runs) },
      { metric: 'divergent cases', value: String(divergent.length) }, { metric: 'flaky units', value: String(perUnit.size) },
    ]);
    for (const d of divergent.slice(0, 5)) ctx.log.warn(`nondeterministic: ${d.unit} (${d.id}) differs across runs`);
    ctx.log.info(`determinism report written to ${file}`);
    return strict && divergent.length ? 1 : 0;
  },
};

const m: Module = {
  id: 'record-determinism-audit',
  name: 'Determinism Audit',
  category: 'record',
  description: 'Re-runs decoded recorded inputs through the original entry several times and reports any unit whose outputs differ across runs, using a stable stringify and per-unit flaky flags.',
  keywords: ['determinism', 'flaky', 'rerun', 'nondeterminism'],
  features: [
    { id: 'record-determinism-audit:rerun-compare', name: 'Rerun compare', description: 'Each recorded input is decoded and re-invoked --runs times (default 3) through the provided --entry module; identical runs collapse, differing runs are captured.', kind: 'command' },
    { id: 'record-determinism-audit:nondet-report', name: 'Nondet report', description: 'Writes .ta/determinism.json with divergent case ids, per-run output variants, timeout/throw markers and the examined-case count.', kind: 'command' },
    { id: 'record-determinism-audit:stable-stringify', name: 'Stable stringify', description: 'Order-sensitive comparison key: sorted object keys, array order, explicit NaN/±Infinity/-0, bigint, Date, Map and Set forms.', kind: 'utility' },
    { id: 'record-determinism-audit:flaky-flag', name: 'Flaky flag', description: 'Units with at least one divergent case are flagged as flaky; --strict turns any divergence into exit code 1 for CI gating.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(determinismCommand);
  },
};

export default m;
