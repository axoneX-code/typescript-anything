import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';

/**
 * port-enum-candidates — finds sets of string/number literal outputs per
 * unit (at least 3 distinct, at most 12) and suggests a union literal type
 * (`type X = 'a' | 'b' | 'c'`) in a marker block, with per-literal counts.
 */
const MARKER_ID = 'port-enum-candidates:enums';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

interface UnitAgg { unit: string; outputs: unknown[]; count: number }

function pascal(s: string): string {
  const ident = s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase());
  const safe = /^[A-Za-z]/.test(ident) ? ident : `Unit${ident}`;
  return safe[0]!.toUpperCase() + safe.slice(1);
}

function aggregate(cases: Case[]): UnitAgg[] {
  const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
  const map = new Map<string, UnitAgg>();
  for (const c of cases) {
    const agg: UnitAgg = map.get(c.unit) ?? { unit: c.unit, outputs: [], count: 0 };
    agg.count++;
    if (c.output !== undefined) {
      try { agg.outputs.push(ser.decode(c.output)); } catch { /* skip undecodable output */ }
    }
    map.set(c.unit, agg);
  }
  return [...map.values()];
}

const MIN_DISTINCT = 3;
const CAP = 12;

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Enum candidate detection',
  description:
    'Finds string/number literal output sets with >=3 distinct values per unit (capped at 12) and appends suggested union literal types in a marker block.',
  transform(source, evidence) {
    if (!evidence.cases.length) return source;
    const units = aggregate(evidence.cases);
    const lines: string[] = [
      `/** enum candidates — string/number literal output sets with >=${MIN_DISTINCT} distinct value(s), cap-${CAP} on union width */`,
    ];
    let candidates = 0;
    for (const u of units) {
      const counts = new Map<string, number>();
      let hasStr = false;
      let hasNum = false;
      for (const v of u.outputs) {
        if (typeof v === 'string') { hasStr = true; }
        else if (typeof v === 'number') { hasNum = true; }
        else continue;
        const key = typeof v === 'string' ? `s:${v}` : `n:${String(v)}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      if (counts.size < MIN_DISTINCT) continue;
      candidates++;
      const name = `${pascal(u.unit)}Literal`;
      if (counts.size > CAP) {
        const widen = hasStr && hasNum ? 'string | number' : hasStr ? 'string' : 'number';
        lines.push(`// ${u.unit}: ${counts.size} distinct literal(s) exceed cap-${CAP} — widen to ${widen} instead of a literal union`);
        continue;
      }
      const lits = [...counts.entries()].map(([key, n]) => {
        const lit = key.startsWith('s:') ? JSON.stringify(key.slice(2)) : key.slice(2);
        return { lit, n };
      });
      lines.push(`// type ${name} = ${lits.map((l) => l.lit).join(' | ')}; // ${counts.size} distinct, ${u.count} case(s)`);
      lines.push(`//   counts: ${lits.map((l) => `${l.lit}x${l.n}`).join(', ')}`);
    }
    if (!candidates) {
      lines.push(`// no literal sets with >=${MIN_DISTINCT} distinct values observed (units scanned: ${units.length})`);
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-enum-candidates',
  name: 'Enum Candidates',
  category: 'port',
  description:
    'Detects per-unit sets of string/number literal outputs with at least three and at most twelve distinct values and suggests union literal types in a reversible marker block.',
  keywords: ['enum', 'literal', 'union', 'port'],
  features: [
    { id: 'port-enum-candidates:literal-sets', name: 'Literal sets', description: 'Top-level string/number output literals are pooled per unit with occurrence counts, keyed by value so distinctness is exact.', kind: 'detector' },
    { id: 'port-enum-candidates:union-emit', name: 'Union emit', description: 'Qualifying units get a suggested `type <Unit>Literal = ...` union of literals (strings JSON-quoted, numbers raw), emitted as comments.', kind: 'transform' },
    { id: 'port-enum-candidates:distinct-count', name: 'Distinct count', description: 'The distinct-value count is reported next to every candidate and each literal carries its occurrence count.', kind: 'detector' },
    { id: 'port-enum-candidates:cap-12', name: 'Cap 12', description: 'Units with more than twelve distinct literals are rejected with a widening suggestion to the primitive base instead of a literal union.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
