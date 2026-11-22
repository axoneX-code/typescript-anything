import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-numeric-parse — strings that parse differently per parser. Radix-dependent
 * hex prefixes, ECMAScript's oversized whitespace set (NBSP, FEFF, LS/PS), signs,
 * '1e999' overflow, literal prefixes (0b/0o/0x) and numeric separators that only
 * BigInt accepts. Every payload records what Number/parseInt/parseFloat/BigInt
 * actually returned on this runtime.
 */

const WS = [' ', '\t', '\n', '\v', '\f', '\r', '\u00a0', '\u1680', '\u2000', '\u2028', '\u2029', '\ufeff'] as const;
const OVERFLOW_TEXTS = ['1e999', '-1e999', '1e-999', '2e308', '1e400', '1e309', '-0.0e-0', '0.1e1'] as const;
const PREFIX_TEXTS = ['0b101', '0o17', '0x1A', '0X1a', '0B1', '0O7', '1_000', '0x1_f', ' 42 ', '', ' ', '.', '+.', '-0'] as const;
const SEPARATOR_TEXTS = ['1_000', '1_000_000', '0x1_F', '1_0.5', '1e1_0', '_1', '1_', '0b10_1'] as const;

function bigintSafe(text: string): unknown {
  try {
    return BigInt(text);
  } catch {
    return 'SyntaxError';
  }
}

const radixCorpus: Corpus = {
  id: 'fuzz-numeric-parse:radix',
  name: 'parseInt radix traps',
  category: 'numeric',
  description: 'Hex prefixes under radix 16 vs 10 vs default, legacy-octal lookalikes, ECMAScript whitespace, signs, and trailing garbage.',
  generate(rng: Rng): unknown {
    const ws = rng.pick(WS);
    const sign = rng.pick(['', '+', '-'] as const);
    if (rng.bool()) {
      // '0x1A': 26 with radix 16 or default, 0 with radix 10.
      const digits = rng.hex(rng.int(1, 3));
      const text = ws + sign + '0x' + digits;
      const roll = rng.int(0, 2);
      const parsed = roll === 0 ? parseInt(text) : roll === 1 ? parseInt(text, 16) : parseInt(text, 10);
      return { text, radix: roll === 0 ? 'default' : roll === 1 ? 16 : 10, parsed };
    }
    if (rng.bool()) {
      // '081' parses as 81 today; engines with legacy octal parse it as 1.
      const oct = '0' + String(rng.int(10, 99));
      return { text: oct, radix: 'mixed', viaParseInt10: parseInt(oct, 10), viaParseIntDefault: parseInt(oct) };
    }
    // Trailing garbage: parseInt stops at the junk, Number gives NaN.
    const text = ws + sign + String(rng.int(1, 999)) + rng.pick(['', 'abc', 'px', '.5', 'e3'] as const);
    return { text, viaParseInt: parseInt(text), viaNumber: Number(text) };
  },
};

const overflowCorpus: Corpus = {
  id: 'fuzz-numeric-parse:overflow',
  name: 'Overflow and exotic literals',
  category: 'numeric',
  description: "'1e999' overflowing to Infinity, '-0.0e-0' underflows to -0, and literal prefixes through Number vs BigInt.",
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      const text = rng.pick(OVERFLOW_TEXTS);
      const via = rng.pick(['Number', 'parseFloat', 'parseInt'] as const);
      const parsed = via === 'Number' ? Number(text) : via === 'parseFloat' ? parseFloat(text) : parseInt(text);
      // JSON.stringify maps Infinity and -Infinity to null — the serialization cliff.
      return { text, via, parsed, jsonForm: JSON.stringify(parsed) };
    }
    const text = rng.pick(PREFIX_TEXTS);
    return { text, viaNumber: Number(text), viaBigInt: bigintSafe(text), viaParseFloat: parseFloat(text) };
  },
};

const prefixesCorpus: Corpus = {
  id: 'fuzz-numeric-parse:prefixes',
  name: 'Literal prefixes and separators',
  category: 'numeric',
  description: '0x/0X/0b/0B/0o/0O prefix spellings and numeric separators that Number() rejects and BigInt() accepts.',
  generate(rng: Rng): unknown {
    const kind = rng.int(0, 2);
    if (kind === 0) {
      const digits = rng.hex(rng.int(1, 6));
      const prefix = rng.pick(['0x', '0X'] as const);
      const text = prefix + digits;
      return { text, viaNumber: Number(text), viaBigInt: bigintSafe(text), viaParseInt: parseInt(text) };
    }
    if (kind === 1) {
      let bits = '';
      for (let i = 0; i < rng.int(1, 8); i++) bits += rng.bool() ? '1' : '0';
      const prefix = rng.pick(['0b', '0B', '0o', '0O'] as const);
      const text = prefix + (prefix === '0b' || prefix === '0B' ? bits : bits.replace(/[01]/g, (b) => (b === '1' ? '7' : '4')));
      return { text, viaNumber: Number(text), viaBigInt: bigintSafe(text) };
    }
    const text = rng.pick(SEPARATOR_TEXTS);
    return { text, viaNumber: Number(text), viaBigInt: bigintSafe(text), sourceLiteralLegal: true };
  },
};

const m: Module = {
  id: 'fuzz-numeric-parse',
  name: 'Numeric Parsing Fuzzer',
  category: 'fuzz',
  description: 'Parser-divergent numeric strings: radix-dependent prefixes, ECMAScript whitespace, overflow to Infinity, and BigInt-only separators.',
  keywords: ['parseint', 'parsefloat', 'radix', 'number', 'bigint', 'fuzz'],
  features: [
    { id: 'fuzz-numeric-parse:radix-traps', name: 'Radix traps', description: 'Hex prefixes under radix 16/10/default and legacy-octal lookalikes.', kind: 'corpus' },
    { id: 'fuzz-numeric-parse:overflow-parse', name: 'Overflow parse', description: "'1e999' to Infinity and '-0.0e-0' to -0 with their JSON null-form.", kind: 'corpus' },
    { id: 'fuzz-numeric-parse:literal-prefixes', name: 'Literal prefixes', description: '0b/0o/0x spellings through Number, BigInt, and parseInt at once.', kind: 'corpus' },
    { id: 'fuzz-numeric-parse:whitespace-signs', name: 'Whitespace and signs', description: 'NBSP/FEFF/LS/PS leading whitespace plus signs and trailing garbage that split the parsers.', kind: 'corpus' },
    { id: 'fuzz-numeric-parse:case-stats', name: 'Fuzz case tally', description: 'Subscribes to fuzz:case and tallies fired/threw counts for this module\'s corpora into the store.', kind: 'hook' },
  ],
  register(ctx) {
    ctx.registerCorpus(radixCorpus);
    ctx.registerCorpus(overflowCorpus);
    ctx.registerCorpus(prefixesCorpus);
    ctx.on('fuzz:case', (payload) => {
      try {
        const p = payload as { corpus?: string; ok?: boolean };
        if (typeof p.corpus !== 'string' || !p.corpus.startsWith('fuzz-numeric-parse:')) return;
        const stats = ctx.store.get<{ fired: number; threw: number }>('fuzz-numeric-parse:stats') ?? { fired: 0, threw: 0 };
        stats.fired++;
        if (p.ok === false) stats.threw++;
        ctx.store.set('fuzz-numeric-parse:stats', stats);
      } catch {
        // stats bookkeeping must never break the fuzz loop
      }
    });
  },
};

export default m;
