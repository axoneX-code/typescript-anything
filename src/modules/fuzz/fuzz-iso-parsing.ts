import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-iso-parsing — ISO 8601 leniency traps. Single-digit fields, the basic
 * form without dashes, omitted seconds, comma decimal separators (legal ISO,
 * rejected by JS), 24:00 midnight, space separators, and offsets with
 * seconds. Every payload carries Date.parse's actual verdict for this runtime.
 */

const pad2 = (n: number): string => String(n).padStart(2, '0');

const laxCorpus: Corpus = {
  id: 'fuzz-iso-parsing:lax',
  name: 'Lax calendar forms',
  category: 'date',
  description: "'2023-01-01' vs '2023-1-1' vs '20230101' — strict and lenient spellings with parsed-epoch agreement checks.",
  generate(rng: Rng): unknown {
    const m = rng.int(1, 12);
    const d = rng.int(1, 28);
    const strict = `2023-${pad2(m)}-${pad2(d)}T00:00:00Z`;
    const variant = rng.int(0, 3);
    let lax: string;
    if (variant === 0) lax = `2023-${m}-${d}`; // single-digit month and day
    else if (variant === 1) lax = `2023${pad2(m)}${pad2(d)}`; // basic form, no separators
    else if (variant === 2) lax = `2023-${pad2(m)}-${pad2(d)}T0:0:0`; // single-digit time
    else lax = `2023-${pad2(m)}-${pad2(d)}T00:00`; // seconds omitted
    const strictMs = Date.parse(strict);
    const laxMs = Date.parse(lax);
    return { strict, lax, strictEpochMs: strictMs, laxEpochMs: laxMs, agree: strictMs === laxMs, laxParses: !Number.isNaN(laxMs) };
  },
};

const commaMidnightCorpus: Corpus = {
  id: 'fuzz-iso-parsing:comma-midnight',
  name: 'Comma decimals and 24:00',
  category: 'date',
  description: "Comma fractional seconds (legal ISO 8601), '24:00' as tomorrow's midnight, and one second past the boundary.",
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // ',' vs '.' — equally legal in ISO 8601, unequally accepted by engines.
      const ms = String(rng.int(0, 999)).padStart(3, '0');
      const dot = `2023-01-01T00:00:00.${ms}Z`;
      const comma = `2023-01-01T00:00:00,${ms}Z`;
      const dotMs = Date.parse(dot);
      const commaMs = Date.parse(comma);
      return { dot, comma, dotEpochMs: dotMs, commaEpochMs: commaMs, agree: dotMs === commaMs, commaParses: !Number.isNaN(commaMs) };
    }
    if (mode === 1) {
      // 24:00 is tomorrow's 00:00 in ISO; engines disagree.
      const day = rng.pick(['2023-01-01', '2023-06-30', '2023-12-31', '2024-02-28'] as const);
      const midnight24 = `${day}T24:00:00Z`;
      const tomorrow = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString();
      const ms24 = Date.parse(midnight24);
      return {
        midnight24,
        edge: `${day}T23:59:59.999Z`,
        tomorrow,
        epoch24: ms24,
        parses24: !Number.isNaN(ms24),
        equalsTomorrow: ms24 === Date.parse(tomorrow),
      };
    }
    // 24:00:01 — one second past the ISO-legal boundary.
    const text = '2023-01-01T24:00:01Z';
    const ms = Date.parse(text);
    return { text, epochMs: ms, parses: !Number.isNaN(ms) };
  },
};

const spaceOffsetCorpus: Corpus = {
  id: 'fuzz-iso-parsing:space-offset',
  name: 'Space separator and second offsets',
  category: 'date',
  description: "'2023-01-01 00:00:00' vs 'T', and '+05:00:30' — offsets with seconds that ISO allows and JS rejects.",
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const spaced = '2023-01-01 00:00:00';
      const iso = '2023-01-01T00:00:00';
      const spacedMs = Date.parse(spaced);
      const isoMs = Date.parse(iso);
      return { spaced, isoT: iso, spacedEpochMs: spacedMs, isoEpochMs: isoMs, agree: spacedMs === isoMs };
    }
    if (mode === 1) {
      // Offset with seconds: valid ISO 8601, rejected by JS engines.
      const off = rng.pick(['+05:00:30', '-08:30:15', '+00:00:01', '+12:34:56'] as const);
      const iso = `2023-07-04T12:00:00${off}`;
      const ms = Date.parse(iso);
      return { iso, epochMs: ms, parses: !Number.isNaN(ms) };
    }
    // Mixed soup: space separator plus a real offset on a padded wall time.
    const off = rng.pick(['Z', '+00:00', '-04:00', '+05:45'] as const);
    const iso = `2023-07-04 ${pad2(rng.int(0, 23))}:${pad2(rng.int(0, 59))}:00${off}`;
    return { iso, epochMs: Date.parse(iso) };
  },
};

const m: Module = {
  id: 'fuzz-iso-parsing',
  name: 'ISO Parsing Fuzzer',
  category: 'fuzz',
  description: 'Lenient ISO spellings, comma decimal seconds, 24:00 midnight, space separators, and offsets with seconds.',
  keywords: ['iso8601', 'date', 'parse', 'fuzz'],
  features: [
    { id: 'fuzz-iso-parsing:lax-forms', name: 'Lax forms', description: 'Single-digit fields, separator-less basic form, and omitted seconds with agreement verdicts.', kind: 'corpus' },
    { id: 'fuzz-iso-parsing:comma-decimals', name: 'Comma decimals', description: "',' vs '.' fractional seconds — same ISO legality, different engine acceptance.", kind: 'corpus' },
    { id: 'fuzz-iso-parsing:midnight-24', name: 'Midnight 24:00', description: "'24:00' as next-day midnight with its equality verdict against tomorrow's 00:00.", kind: 'corpus' },
    { id: 'fuzz-iso-parsing:space-separator', name: 'Space separator', description: 'Space-for-T spellings and ISO-legal offsets-with-seconds that engines reject.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(laxCorpus);
    ctx.registerCorpus(commaMidnightCorpus);
    ctx.registerCorpus(spaceOffsetCorpus);
  },
};

export default m;
