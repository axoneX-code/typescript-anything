import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-numeric-infer — classifies the number evidence behind each unit:
 * all-integer (with a Number.isInteger audit), all-finite, NaN-present, and
 * bigint-observed. Numbers are collected from decoded values with a bounded
 * depth/breadth walk so huge or self-similar evidence cannot stall the port.
 */
const MARKER_ID = 'port-numeric-infer:numeric';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface NumScan { nums: number[]; bigints: number; visited: number }
interface UnitAgg { unit: string; values: unknown[]; count: number }

function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, values: [], count: 0 };
    agg.count++;
    for (const encoded of [c.input, c.output]) {
      if (encoded === undefined) continue;
      try { agg.values.push(ser.decode(encoded)); } catch { /* skip undecodable evidence value */ }
    }
    map.set(c.unit, agg);
  }
  return [...map.values()];
}

/** Collect numbers/bigints from a decoded value; depth <= 4, breadth <= 64. */
function scanNumbers(v: unknown, depth: number, acc: NumScan): void {
  if (depth > 4 || acc.visited > 2048) return;
  acc.visited++;
  if (typeof v === 'number') { acc.nums.push(v); return; }
  if (typeof v === 'bigint') { acc.bigints++; return; }
  if (v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) {
    for (const e of v.slice(0, 64)) scanNumbers(e, depth + 1, acc);
    return;
  }
  if (v instanceof Map) {
    let n = 0;
    for (const [k, val] of v) {
      if (n++ >= 64) break;
      scanNumbers(k, depth + 1, acc);
      scanNumbers(val, depth + 1, acc);
    }
    return;
  }
  if (v instanceof Set) {
    let n = 0;
    for (const e of v) {
      if (n++ >= 64) break;
      scanNumbers(e, depth + 1, acc);
    }
    return;
  }
  for (const val of Object.values(v as Record<string, unknown>).slice(0, 64)) {
    scanNumbers(val, depth + 1, acc);
  }
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Numeric classification',
  description:
    'Classifies number evidence per unit (all-integer with Number.isInteger audit, all-finite, NaN-present, bigint-observed) and appends a marker-block report with suggested number types.',
  transform(source, evidence) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const rows: string[] = [];
    for (const u of units) {
      const acc: NumScan = { nums: [], bigints: 0, visited: 0 };
      for (const v of u.values) scanNumbers(v, 0, acc);
      const total = acc.nums.length;
      const ints = acc.nums.filter((n) => Number.isInteger(n)).length;
      const finite = acc.nums.filter((n) => Number.isFinite(n)).length;
      const nan = acc.nums.some((n) => Number.isNaN(n));
      const allInt = total > 0 && ints === total;
      const allFinite = total > 0 && finite === total;
      const suggest = allInt && allFinite && !nan
        ? 'number /* int */'
        : nan
          ? 'number /* NaN observed — guard before arithmetic */'
          : allFinite
            ? 'number'
            : total > 0
              ? 'number /* non-finite observed */'
              : 'no numeric evidence';
      rows.push(
        `// | ${u.unit} | ${total} | ${ints}/${total} | ${total ? (allFinite ? 'yes' : 'no') : 'n/a'} | ${nan ? 'yes' : 'no'} | ${acc.bigints} | ${suggest} |`,
      );
    }
    const lines: string[] = [
      `/** numeric evidence — ${units.length} unit(s); numbers collected from decoded values (depth <= 4, breadth <= 64) with Number.isInteger / Number.isFinite audits */`,
      '// | unit | numbers | integers | all-finite | NaN | bigints | suggested type |',
      ...rows,
    ];
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-numeric-infer',
  name: 'Numeric Inference',
  category: 'port',
  description:
    'Classifies per-unit numeric evidence (integers, finiteness, NaN, bigints) from decoded cases and appends a marker-block report that suggests number /* int */ or guarded number types.',
  keywords: ['number', 'integer', 'finite', 'nan', 'bigint', 'port'],
  features: [
    { id: 'port-numeric-infer:int-classify', name: 'Integer classification', description: 'A unit where every observed number passes Number.isInteger gets the number /* int */ suggestion with the exact integer ratio reported.', kind: 'transform' },
    { id: 'port-numeric-infer:finite-audit', name: 'Finite audit', description: 'Number.isFinite is audited per number so Infinity / -Infinity occurrences downgrade the suggestion to a guarded number form.', kind: 'transform' },
    { id: 'port-numeric-infer:nan-flag', name: 'NaN flag', description: 'A single NaN observation flips the suggested type to number with an explicit NaN-guard note instead of an int annotation.', kind: 'detector' },
    { id: 'port-numeric-infer:bigint-note', name: 'BigInt note', description: 'bigint occurrences are counted separately and reported per unit so bigint vs number boundaries stay visible.', kind: 'detector' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
