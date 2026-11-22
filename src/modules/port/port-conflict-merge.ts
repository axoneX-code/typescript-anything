import type { Case, Module, PortTransform } from '../../types.js';
import { createSerializer } from '../../codecs-core.js';
import { markBegin, markEnd } from '../../markers.js';
import { fnv1aHex } from '../../util.js';

/**
 * port-conflict-merge — audits evidence for contradictions per unit: the
 * same input producing outputs of different kinds (string, later number),
 * or a unit whose outputs drift across kinds at all. Conflicted units are
 * listed in a warning marker block with case references and a suggested
 * `unknown` fallback type.
 */
const MARKER_ID = 'port-conflict-merge:conflicts';

/** Append a marker block so stripMarkerBlocks restores the source byte-exactly. */
function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

function pascal(s: string): string {
  const ident = s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string | undefined) => (c ?? '').toUpperCase());
  const safe = /^[A-Za-z]/.test(ident) ? ident : `Unit${ident}`;
  return safe[0]!.toUpperCase() + safe.slice(1);
}

function baseKind(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  switch (typeof v) {
    case 'string': return 'string';
    case 'number': return 'number';
    case 'boolean': return 'boolean';
    case 'bigint': return 'bigint';
    case 'symbol': return 'symbol';
    case 'function': return 'function';
  }
  if (Array.isArray(v)) return 'array';
  if (v instanceof Map) return 'map';
  if (v instanceof Set) return 'set';
  if (v instanceof Date) return 'date';
  if (v instanceof RegExp) return 'regexp';
  if (v instanceof Error) return 'error';
  if (typeof v === 'object') return 'object';
  return 'opaque';
}

/** Order-stable, depth-bounded identity key for a decoded value. */
function stableKey(v: unknown, depth = 0): string {
  if (depth > 4) return '<deep>';
  if (v === null) return 'null';
  switch (typeof v) {
    case 'undefined': return 'undef';
    case 'number': return Number.isNaN(v) ? 'NaN' : `n:${String(v)}`;
    case 'string': return `s:${v}`;
    case 'boolean': return v ? 'b:1' : 'b:0';
    case 'bigint': return `g:${String(v)}`;
    case 'symbol':
    case 'function':
      return typeof v;
    case 'object': {
      if (Array.isArray(v)) return `[${v.slice(0, 16).map((e) => stableKey(e, depth + 1)).join(',')}]${v.length > 16 ? `+${v.length}` : ''}`;
      if (v instanceof Map) return `map{${[...v].slice(0, 16).map(([k, x]) => `${stableKey(k, depth + 1)}=${stableKey(x, depth + 1)}`).sort().join(',')}}`;
      if (v instanceof Set) return `set{${[...v].slice(0, 16).map((e) => stableKey(e, depth + 1)).sort().join(',')}}`;
      if (v instanceof Date) return `d:${String(v.getTime())}`;
      const obj = v as Record<string, unknown>;
      const keys = Object.keys(obj).sort();
      return `{${keys.slice(0, 24).map((k) => `${JSON.stringify(k)}:${stableKey(obj[k], depth + 1)}`).join(',')}}`;
    }
  }
  return 'opaque';
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Evidence conflict audit',
  description:
    'Detects per-unit evidence contradictions (identical inputs producing different output kinds) and appends a warning marker block listing conflicted units, case references, and a suggested unknown fallback.',
  transform(source, evidence) {
    if (!evidence.cases.length) return source;
    const ser = createSerializer([], { maxDepth: 64, maxWidth: 1000, maxString: 1_000_000 });
    const byUnit = new Map<string, Case[]>();
    for (const c of evidence.cases) {
      const list = byUnit.get(c.unit) ?? [];
      list.push(c);
      byUnit.set(c.unit, list);
    }
    const lines: string[] = ['/** evidence contradiction audit — identical inputs producing different output kinds */'];
    const conflicted: string[] = [];
    for (const [unit, cases] of byUnit) {
      const byInput = new Map<string, Array<{ id: string; kind: string | null }>>();
      for (const c of cases) {
        let key = '(no-input)';
        try { key = stableKey(ser.decode(c.input)); } catch { key = '(undecodable)'; }
        let kind: string | null = null;
        if (c.output !== undefined) {
          try { kind = baseKind(ser.decode(c.output)); } catch { kind = '(undecodable)'; }
        }
        const obs = byInput.get(key) ?? [];
        obs.push({ id: c.id, kind });
        byInput.set(key, obs);
      }
      const issues: string[] = [];
      for (const [key, obs] of byInput) {
        const kinds = [...new Set(obs.map((o) => o.kind).filter((k): k is string => k !== null))];
        if (kinds.length < 2) continue;
        const refs = obs.filter((o) => o.kind !== null).map((o) => `${o.id}->${o.kind}`).slice(0, 6);
        issues.push(`input#${fnv1aHex(key).slice(0, 6)} produced ${kinds.join(' vs ')} (cases: ${refs.join(', ')})`);
      }
      const allKinds = new Set<string>();
      for (const c of cases) {
        if (c.output === undefined) continue;
        try { allKinds.add(baseKind(ser.decode(c.output))); } catch { /* skip undecodable output */ }
      }
      if (issues.length) {
        conflicted.push(unit);
        lines.push(`// WARNING ${unit}: ${issues.length} contradicting input group(s):`);
        for (const issue of issues) lines.push(`//   ${issue}`);
        lines.push(`//   suggested fallback: type ${pascal(unit)}Output = unknown; // narrow per branch after splitting overloads`);
      } else if (allKinds.size > 1) {
        conflicted.push(unit);
        lines.push(`// WARNING ${unit}: outputs drift across kinds (${[...allKinds].join(', ')}) over ${cases.length} case(s) — consider an unknown fallback`);
      }
    }
    if (!conflicted.length) {
      lines.push(`// no evidence contradictions across ${byUnit.size} unit(s) / ${evidence.cases.length} case(s) — inferred types are safe to trust`);
    } else {
      lines.push(`// conflicted unit(s): ${conflicted.join(', ')} — treat their output boundaries as unknown until re-recorded`);
    }
    return appendMarked(source, MARKER_ID, lines);
  },
};

const m: Module = {
  id: 'port-conflict-merge',
  name: 'Evidence Conflict Merge',
  category: 'port',
  description:
    'Audits recorded evidence for per-unit contradictions (one input producing string, later number) and appends a warning marker block with conflicted units, case references, and unknown-fallback suggestions.',
  keywords: ['conflict', 'contradiction', 'unknown', 'evidence', 'port'],
  features: [
    { id: 'port-conflict-merge:contradiction-detect', name: 'Contradiction detection', description: 'Cases are grouped by a stable input key; groups whose observed output kinds differ are contradictions, and units whose outputs drift across kinds are flagged too.', kind: 'detector' },
    { id: 'port-conflict-merge:unknown-fallback', name: 'Unknown fallback', description: 'Every conflicted unit gets a suggested `type <Unit>Output = unknown` fallback comment instead of an unsafe narrow type.', kind: 'transform' },
    { id: 'port-conflict-merge:unit-list', name: 'Unit list', description: 'The marker block ends with the full list of conflicted units so downstream reviews can scan them at a glance.', kind: 'transform' },
    { id: 'port-conflict-merge:case-refs', name: 'Case refs', description: 'Each contradiction lists the contributing case ids with the output kind they produced (up to six refs per group).', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
