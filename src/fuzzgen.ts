/**
 * fuzzgen.ts - adversarial value generators for the typescript-anything fuzzing engine.
 *
 * Sixty deterministic generators driven only by the injected Rnd, so a seed
 * replays the exact same corpus. Values are picked to break naive ports:
 * UTF-16 surrogate pairs, normalization forms, locale casing edges, float
 * precision traps, Date boundaries, sparse/cyclic/frozen structures, and
 * regex source strings that only fail once compiled. The only import is the
 * shared contracts module (type-only); everything below is pure functions
 * over language built-ins.
 */

import type { FuzzGenerator, Rnd } from "./contracts.js";

export const FUZZ_GENERATORS: FuzzGenerator[] = [
  {
    id: "astral-emoji",
    name: "Astral emoji soup with ZWJ",
    category: "unicode",
    tags: ["unicode", "string", "astral", "emoji"],
    trap: "Astral-plane emoji occupy two UTF-16 code units each, so length, charAt, slice, and per-character loops count them as two, and ZWJ sequences make grapheme counting disagree with code point counting.",
    gen(rnd: Rnd): unknown {
      let out: string = "";
      const n: number = rnd.int(3, 8);
      for (let i = 0; i < n; i++) {
        out += String.fromCodePoint(rnd.int(0x1f600, 0x1faff));
        if (rnd.bool(0.4)) out += "\u200d" + String.fromCodePoint(rnd.int(0x1f300, 0x1f9ff));
        if (rnd.bool(0.25)) out += "x";
      }
      return out;
    },
  },
  {
    id: "bom-prefix",
    name: "BOM-prefixed text",
    category: "string",
    tags: ["string", "unicode", "bom"],
    trap: "A leading U+FEFF is stripped by some decoders and kept by others, so byte-identical text compares unequal and hashes differently across layers.",
    gen(rnd: Rnd): unknown {
      return "\ufeff" + rnd.str(rnd.int(2, 8)) + "\ufeff" + rnd.str(rnd.int(1, 4));
    },
  },
  {
    id: "istanbul-i",
    name: "Istanbul dotted-i casing",
    category: "unicode",
    tags: ["unicode", "string", "case"],
    trap: "Turkish dotted and dotless i letters fold into each other under locale-aware casing, so naive toUpperCase and toLowerCase produce the wrong glyph and break equality checks.",
    gen(rnd: Rnd): unknown {
      const words: string[] = ["istanbul", "Istanbul", "\u0130stanbul", "\u0131stanbul", "ISTANBUL"];
      return rnd.pick(words) + " " + rnd.pick(words) + " " + rnd.pick(["i", "I", "\u0130", "\u0131"]);
    },
  },
  {
    id: "combining-marks",
    name: "Decomposed vs precomposed marks",
    category: "unicode",
    tags: ["unicode", "string", "normalization"],
    trap: "Decomposed and precomposed forms render identically but differ in code units, so equality, length, and hashing disagree depending on when normalization ran.",
    gen(rnd: Rnd): unknown {
      const pairs: [string, string][] = [
        ["cafe\u0301", "caf\u00e9"],
        ["A\u030a", "\u00c5"],
        ["e\u0301", "\u00e9"],
        ["o\u0308", "\u00f6"],
        ["n\u0303", "\u00f1"],
      ];
      const p: [string, string] = rnd.pick(pairs);
      return p[0] + " " + p[1];
    },
  },
  {
    id: "rtl-arabic",
    name: "RTL runs with bidi marks",
    category: "unicode",
    tags: ["unicode", "string", "bidi"],
    trap: "Bidirectional runs reorder visually while logical positions stay fixed, so any code that assumes left-to-right positional meaning is silently wrong.",
    gen(rnd: Rnd): unknown {
      const marks: string[] = ["\u200e", "\u200f", "\u061c"];
      return (
        rnd.str(rnd.int(2, 6)) +
        "\u0627\u0644\u0639\u0631\u0628\u064a\u0629" +
        rnd.pick(marks) +
        "\u05e9\u05dc\u05d5\u05dd" +
        rnd.pick(marks) +
        rnd.str(rnd.int(2, 6))
      );
    },
  },
  {
    id: "zero-width",
    name: "Zero-width chars in words",
    category: "unicode",
    tags: ["unicode", "string", "invisible"],
    trap: "Invisible zero-width characters hide inside ordinary words, defeating exact matching, length checks, and deduplication that trust the visible text.",
    gen(rnd: Rnd): unknown {
      const zw: string[] = ["\u200b", "\u200c", "\u200d", "\ufeff"];
      const words: string[] = ["word", "text", "key", "id", "name"];
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 5); i++) {
        out += rnd.pick(words);
        if (rnd.bool(0.75)) out += rnd.pick(zw);
      }
      return out;
    },
  },
  {
    id: "lone-surrogates",
    name: "Lone surrogate code units",
    category: "unicode",
    tags: ["unicode", "string", "surrogate"],
    trap: "Unpaired surrogate code units are invalid Unicode scalars, so encodeURIComponent throws, JSON libraries choke, and UTF-8 transcoding drops or replaces them.",
    gen(rnd: Rnd): unknown {
      const units: number[] = [0xd800, 0xdbff, 0xdc00, 0xdfff];
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 6); i++) {
        out += String.fromCharCode(rnd.pick(units));
        if (rnd.bool(0.4)) out += "ab";
      }
      return out;
    },
  },
  {
    id: "unicode-nfc",
    name: "NFC composed vs raw",
    category: "unicode",
    tags: ["unicode", "string", "normalization"],
    trap: "The same visible text exists in composed and decomposed forms, so equality and hashing flip depending on whether normalization ran before the comparison.",
    gen(rnd: Rnd): unknown {
      const words: string[] = ["cafe\u0301", "A\u030a", "e\u0301", "o\u0308", "n\u0303"];
      const w: string = rnd.pick(words);
      return rnd.bool() ? w.normalize("NFC") : w;
    },
  },
  {
    id: "unicode-nfkd",
    name: "NFKD compatibility forms",
    category: "unicode",
    tags: ["unicode", "string", "normalization"],
    trap: "NFKD collapses fullwidth, ligature, and compatibility forms into plain ASCII, so canonically distinct inputs normalize to identical outputs.",
    gen(rnd: Rnd): unknown {
      const words: string[] = ["\uff21\uff22\uff23", "\u2160\u2161", "\ufb01\ufb02\ufb03", "\u2126\u212a", "\u00c5\u00e9"];
      return rnd.pick(words).normalize("NFKD");
    },
  },
  {
    id: "crlf-mix",
    name: "Mixed line separators",
    category: "string",
    tags: ["string", "lines"],
    trap: "Five line separators (CR, LF, CRLF, U+2028, U+2029) split text into inconsistent line counts depending on which splitter the port actually uses.",
    gen(rnd: Rnd): unknown {
      const seps: string[] = ["\r\n", "\r", "\n", "\u2028", "\u2029"];
      let out: string = rnd.str(rnd.int(2, 8));
      for (let i = 0; i < rnd.int(2, 6); i++) out += rnd.pick(seps) + rnd.str(rnd.int(2, 8));
      return out;
    },
  },
  {
    id: "nul-bytes",
    name: "Embedded NUL bytes",
    category: "string",
    tags: ["string", "nul"],
    trap: "Embedded NUL characters terminate C strings, truncate some parsers, and print as nothing in logs, so truncation bugs reproduce only for these inputs.",
    gen(rnd: Rnd): unknown {
      return "\u0000" + rnd.str(rnd.int(1, 5)) + "\u0000" + rnd.str(rnd.int(1, 5)) + "\u0000";
    },
  },
  {
    id: "control-chars",
    name: "C0/C1 control characters",
    category: "string",
    tags: ["string", "control"],
    trap: "Raw C0/C1 control bytes are stripped or reinterpreted by terminals, XML parsers, and JSON sanitizers, so round-tripping through any of them changes the value.",
    gen(rnd: Rnd): unknown {
      const codes: number[] = [0x00, 0x07, 0x08, 0x0b, 0x0c, 0x1b, 0x1f, 0x7f, 0x80, 0x85, 0x9f];
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 5); i++) out += rnd.str(rnd.int(1, 4)) + String.fromCharCode(rnd.pick(codes));
      return out + rnd.str(rnd.int(1, 3));
    },
  },
  {
    id: "turkish-case",
    name: "Turkish i permutations",
    category: "unicode",
    tags: ["unicode", "string", "case"],
    trap: "The four i and I letter forms fold into each other differently per locale, so case-insensitive comparison built on toLowerCase yields both false matches and false misses.",
    gen(rnd: Rnd): unknown {
      const chars: string[] = ["i", "I", "\u0131", "\u0130"];
      let out: string = "";
      for (let i = 0; i < rnd.int(4, 8); i++) out += rnd.pick(chars);
      return out;
    },
  },
  {
    id: "greek-sigma",
    name: "Greek final sigma mix",
    category: "unicode",
    tags: ["unicode", "string", "case"],
    trap: "Final sigma and regular sigma are distinct code points that case-fold into each other contextually, so Greek conversion and equality fail without special-casing word ends.",
    gen(rnd: Rnd): unknown {
      const parts: string[] = [
        "\u03bf\u0394\u0399\u039a\u039f\u03a3 \u03c3 \u039f\u0394\u0399\u039a\u039f\u03a3",
        "\u03bf\u03b4\u03b9\u03ba\u03bf\u03c2",
        "\u03bf\u03b4\u03b9\u03ba\u03bf\u03c3",
        "\u03c3\u03c2\u03a3",
      ];
      return rnd.pick(parts) + " " + rnd.pick(parts);
    },
  },
  {
    id: "fullwidth",
    name: "Fullwidth alphanumerics",
    category: "unicode",
    tags: ["unicode", "string", "width"],
    trap: "Fullwidth digits and letters look like their ASCII twins but are different code points, so numeric parsing, sorting, and matching silently miss them.",
    gen(rnd: Rnd): unknown {
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 5); i++) {
        out += rnd.bool()
          ? String.fromCodePoint(0xff10 + rnd.int(0, 9))
          : String.fromCharCode(48 + rnd.int(0, 9));
        out += rnd.bool()
          ? String.fromCodePoint(0xff21 + rnd.int(0, 25))
          : String.fromCharCode(97 + rnd.int(0, 25));
      }
      return out;
    },
  },
  {
    id: "ligatures",
    name: "Ligature characters in words",
    category: "unicode",
    tags: ["unicode", "string", "ligature"],
    trap: "Ligature characters render as two letters but count as one code unit, so search, replace, and length logic that expects the expanded letters fails.",
    gen(rnd: Rnd): unknown {
      const words: string[] = ["\ufb01le", "\ufb02ow", "sti\ufb00", "o\ufb03ce", "a\ufb04uent", "sta\ufb01"];
      let out: string = "";
      for (let i = 0; i < rnd.int(1, 3); i++) out += (i > 0 ? " " : "") + rnd.pick(words);
      return out;
    },
  },
  {
    id: "math-alphanumeric",
    name: "Mathematical alphanumerics",
    category: "unicode",
    tags: ["unicode", "string", "astral"],
    trap: "Mathematical alphanumerics are astral code points that NFKD-normalize back to plain letters, so length, indexing, and normalization disagree with the visible text.",
    gen(rnd: Rnd): unknown {
      const bases: number[] = [0x1d400, 0x1d434, 0x1d49c, 0x1d504, 0x1d538, 0x1d55c, 0x1d7ce, 0x1d7d8];
      const base: number = rnd.pick(bases);
      const span: number = base >= 0x1d7ce ? 10 : 26;
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 6); i++) out += String.fromCodePoint(base + rnd.int(0, span - 1));
      return out;
    },
  },
  {
    id: "case-fold-edge",
    name: "Multi-char case folding",
    category: "unicode",
    tags: ["unicode", "string", "case"],
    trap: "These characters case-map to multi-character results, so single-character toUpperCase or toLowerCase rewrites produce strings longer or shorter than predicted.",
    gen(rnd: Rnd): unknown {
      const chars: string[] = ["\u1e9b", "\u01f0", "\u03b0", "\u00df", "\u0130", "\ufb03"];
      let out: string = "";
      for (let i = 0; i < rnd.int(2, 4); i++) out += rnd.pick(chars);
      return out;
    },
  },
  {
    id: "json-u2028",
    name: "JSON with raw U+2028/U+2029",
    category: "string",
    tags: ["string", "json", "unicode"],
    trap: "JSON.stringify leaves raw U+2028 and U+2029 unescaped, which is valid JSON but breaks eval-style consumers and pre-ES2019 JavaScript literals.",
    gen(rnd: Rnd): unknown {
      return JSON.stringify(rnd.str(rnd.int(2, 6)) + "\u2028" + rnd.str(rnd.int(2, 6)) + "\u2029" + rnd.str(rnd.int(2, 6)));
    },
  },
  {
    id: "xml-entities",
    name: "XML entity soup",
    category: "string",
    tags: ["string", "xml", "escaping"],
    trap: "Half-decoded entity text mixes literal markup with escape sequences, so both double-escaping and double-decoding corrupt the value on the next pass.",
    gen(rnd: Rnd): unknown {
      const parts: string[] = ["&lt;", "&amp;", "&#x1F600;", "&#38;", "&", "<", ">", "&nbsp;"];
      let out: string = "";
      for (let i = 0; i < rnd.int(3, 7); i++) out += rnd.pick(parts);
      return out;
    },
  },
  {
    id: "url-encoding",
    name: "Partially percent-encoded URLs",
    category: "string",
    tags: ["string", "url", "encoding"],
    trap: "Partially percent-encoded strings make decodeURIComponent throw on stray percent signs while decodeURI passes them through, so validation paths diverge.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["a%2fb%c", "%zz", "%", "http://h/p%2f%2Fq", "%u00e9", "%%2f", "%2", "%25", "%2G"]);
    },
  },
  {
    id: "percent-edge",
    name: "Percent-padded strings",
    category: "string",
    tags: ["string", "format"],
    trap: "Percent-heavy strings collide with format-string engines, so printf-style interpolation consumes or chokes on the stray specifiers.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["100%", "%%", "%s%d%i", "%", "%d %i %f", "%%%s", "%" + rnd.str(2) + "%"]);
    },
  },
  {
    id: "neg-zero",
    name: "Negative zero",
    category: "number",
    tags: ["number", "sign"],
    trap: "Negative zero equals positive zero but stringifies and signs differently, so sign-preserving arithmetic and serialization round-trips flip it.",
    gen(rnd: Rnd): unknown {
      return rnd.bool() ? 0 : -0;
    },
  },
  {
    id: "nan-value",
    name: "NaN and finite neighbors",
    category: "number",
    tags: ["number", "nan"],
    trap: "NaN is unequal to itself, so equality-based dedup, sorting, and Map or Set keys treat one NaN as many distinct values.",
    gen(rnd: Rnd): unknown {
      return rnd.pick([NaN, 0, -0, 1, -1, 0.1, 1e-300]);
    },
  },
  {
    id: "infinities",
    name: "Infinities and overflow boundary",
    category: "number",
    tags: ["number", "infinity"],
    trap: "Infinities serialize as null under JSON, poison arithmetic that expected finite bounds, and sit one multiplication away from the finite maximum.",
    gen(rnd: Rnd): unknown {
      const mv: number = Number.MAX_VALUE;
      return rnd.pick([Infinity, -Infinity, mv, mv * 1.0000001, -mv * 1.0000001]);
    },
  },
  {
    id: "safe-int-edge",
    name: "Safe integer edges",
    category: "number",
    tags: ["number", "precision"],
    trap: "Integers past 2^53 lose units in the last place, so +1 and +2 collapse toward the same double and bit-exact round-trips through Number fail.",
    gen(rnd: Rnd): unknown {
      const b: number = Number.MAX_SAFE_INTEGER;
      return rnd.pick([b, b - 1, b + 1, b + 2, -b, -b - 1, -b - 2]);
    },
  },
  {
    id: "float-sum",
    name: "Decimal float sums",
    category: "number",
    tags: ["number", "float", "precision"],
    trap: "Binary floating point makes simple decimal sums land on values like 0.30000000000000004, so equality against the decimal expectation fails.",
    gen(rnd: Rnd): unknown {
      const pool: number[] = [0.1, 0.2, 0.3, 1e-16, 1e17];
      return rnd.pick(pool) + rnd.pick(pool);
    },
  },
  {
    id: "exponent-formats",
    name: "Exponent notation switch points",
    category: "number",
    tags: ["number", "format", "exponent"],
    trap: "String(number) switches notation at 1e-7 and 1e21, so digit-counting and parsing logic sees two different textual shapes for adjacent values.",
    gen(rnd: Rnd): unknown {
      return rnd.pick([1e-6, 1e-7, 9.9999999e-7, 1.0000001e-6, 1e20, 1e21, 1e-21, 1e-323]);
    },
  },
  {
    id: "denormal",
    name: "Denormal doubles",
    category: "number",
    tags: ["number", "denormal"],
    trap: "Denormals flush to zero under multiplication and slip past integer-based epsilon checks, so tiny-value preservation silently fails.",
    gen(rnd: Rnd): unknown {
      const mv: number = Number.MIN_VALUE;
      return rnd.pick([mv, mv * rnd.int(1, 64), mv / 2, 1e-320, 2.2250738585072014e-308]);
    },
  },
  {
    id: "overflow-to-inf",
    name: "Overflow to Infinity",
    category: "number",
    tags: ["number", "infinity", "overflow"],
    trap: "Products of large finite doubles overflow to Infinity, so code that checks isFinite before multiplying still ends up with infinities after.",
    gen(rnd: Rnd): unknown {
      const a: number = rnd.pick([1e308, 1e200, Number.MAX_VALUE, 1e160]);
      const b: number = rnd.pick([1e100, 1e308, 10, 1e50]);
      return rnd.bool() ? a * b : a + b;
    },
  },
  {
    id: "parseint-weird",
    name: "Weird parseInt strings",
    category: "number",
    tags: ["number", "parse", "string"],
    trap: "parseInt and Number disagree on hex prefixes, leading whitespace, and trailing garbage, so one string parses differently per parser.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["0x", "  0x1f", "1e3", "+0x10", "08", "infinity", "0b101", "  42abc", "-0x1f"]);
    },
  },
  {
    id: "parsefloat-weird",
    name: "Weird parseFloat strings",
    category: "number",
    tags: ["number", "parse", "string"],
    trap: "Malformed numeric strings parse partially or to Infinity instead of NaN under parseFloat, so validation through Number versus parseFloat diverges.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["1e", ".", "5.", ".5e3", "0.10.0", "5e-", "0x10p3", "Infinity", "1e1000", "+.5"]);
    },
  },
  {
    id: "tofixed-precision",
    name: "toFixed rounding traps",
    category: "number",
    tags: ["number", "rounding"],
    trap: "toFixed rounds through the binary representation, so values like 2.675 round down where decimal arithmetic would round up.",
    gen(rnd: Rnd): unknown {
      return rnd.pick([1.005, 2.675, 1.255, 0.5, 1.45, 1.05, 0.15, 2.55, 8.575, 1.265]);
    },
  },
  {
    id: "hex-literals",
    name: "Hex/octal/binary literal forms",
    category: "number",
    tags: ["number", "literal", "parse"],
    trap: "Numeric literal syntax with prefixes and underscore separators parses in source code but returns NaN through Number(), so lookalike strings and numbers mismatch.",
    gen(rnd: Rnd): unknown {
      const radix: number = rnd.pick([16, 8, 2]);
      const len: number = rnd.int(1, 8);
      let digits: string = "";
      for (let i = 0; i < len; i++) {
        if (radix === 16) digits += rnd.hex(1);
        else if (radix === 8) digits += String(rnd.int(0, 7));
        else digits += String(rnd.int(0, 1));
      }
      const prefix: string = radix === 16 ? "0x" : radix === 8 ? "0o" : "0b";
      const roll: number = rnd.int(0, 2);
      if (roll === 0) return parseInt(digits, radix);
      if (roll === 1) return prefix + digits;
      return digits.length > 1 ? prefix + digits.slice(0, 1) + "_" + digits.slice(1) : "1_000";
    },
  },
  {
    id: "bigint-huge",
    name: "Huge bigints",
    category: "bigint",
    tags: ["bigint", "huge"],
    trap: "Bigints beyond 64 bits have no Number or JSON representation, so any coercion to double loses the high bits silently.",
    gen(rnd: Rnd): unknown {
      const v: bigint = rnd.bigInt(rnd.int(64, 512));
      if (rnd.bool(0.3)) return BigInt("0x" + rnd.hex(rnd.int(1, 64)));
      return rnd.bool() ? v : -v;
    },
  },
  {
    id: "bigint-negative",
    name: "Negative bigint Int64 edges",
    category: "bigint",
    tags: ["bigint", "negative", "int64"],
    trap: "Negative bigints crossing the signed 64-bit boundary alias Int64 edges, so narrowing conversions wrap, throw, or clamp depending on the path.",
    gen(rnd: Rnd): unknown {
      const i64Min: bigint = -(2n ** 63n);
      return rnd.pick([i64Min, i64Min - 1n, i64Min + 1n, -(2n ** 64n), i64Min * 3n, -9223372036854775809n]);
    },
  },
  {
    id: "dst-boundary",
    name: "DST transition instants",
    category: "date",
    tags: ["date", "dst"],
    trap: "Clock time repeats or skips an hour across DST transitions, so hour arithmetic on local times double-counts or loses an hour near the boundary.",
    gen(rnd: Rnd): unknown {
      const spring: number = Date.UTC(2023, 2, 12, 7) + rnd.int(-3600000, 3600000);
      const fall: number = Date.UTC(2023, 10, 5, 6) + rnd.int(-3600000, 3600000);
      return new Date(rnd.bool() ? spring : fall);
    },
  },
  {
    id: "epoch-edges",
    name: "Epoch millisecond boundaries",
    category: "date",
    tags: ["date", "epoch", "boundary"],
    trap: "The maximum representable date is one millisecond short of the next tick, so boundary+1 becomes an Invalid Date whose methods all return NaN.",
    gen(rnd: Rnd): unknown {
      const ms: number = rnd.pick([0, -1, 8640000000000000, 8640000000000001, -8640000000000000]);
      return new Date(ms);
    },
  },
  {
    id: "year-9999",
    name: "Year 9999 ceiling",
    category: "date",
    tags: ["date", "boundary"],
    trap: "The year 9999 ceiling collides with sentinel values like 9999-12-31 used by SQL and parsers, so clamping and comparison logic misclassifies it.",
    gen(rnd: Rnd): unknown {
      const base: number = Date.UTC(9999, 11, 31, 23, 59, 59, 999);
      return new Date(rnd.bool(0.6) ? base : base + rnd.int(-1000, 0));
    },
  },
  {
    id: "leap-day",
    name: "Leap-day dates",
    category: "date",
    tags: ["date", "calendar"],
    trap: "Feb 29 silently rolls into March 1 in non-leap century years like 1900, so leap-year checks and date round-trips disagree.",
    gen(rnd: Rnd): unknown {
      const year: number = rnd.pick([2024, 2000, 1600, 1900, 2100]);
      return new Date(Date.UTC(year, 1, 29, rnd.int(0, 23), rnd.int(0, 59)));
    },
  },
  {
    id: "feb29-nonleap",
    name: "Feb 29 in non-leap years",
    category: "date",
    tags: ["date", "calendar", "object"],
    trap: "A Feb 29 component object in a non-leap year is valid data but unconstructable as a Date, so validation that only checks ranges accepts it.",
    gen(rnd: Rnd): unknown {
      return { year: rnd.pick([1900, 2100]), month: 1, day: 29 };
    },
  },
  {
    id: "iso-offsets",
    name: "ISO with exotic offsets",
    category: "date",
    tags: ["date", "iso", "offset"],
    trap: "Extreme and fractional UTC offsets like +05:45 and +14:00 parse differently across ISO parsers, so timestamps shift by whole hours between layers.",
    gen(rnd: Rnd): unknown {
      const off: string = rnd.pick(["+00:00", "Z", "-05:00", "+05:45", "+14:00", "-09:30"]);
      const h: string = String(rnd.int(0, 23)).padStart(2, "0");
      const m: string = String(rnd.int(0, 59)).padStart(2, "0");
      return "2023-07-04T" + h + ":" + m + ":00" + off;
    },
  },
  {
    id: "pre-epoch",
    name: "Pre-epoch dates",
    category: "date",
    tags: ["date", "history"],
    trap: "Negative milliseconds and years 0-99 hit the two-digit year remapping rule, so constructing from small year numbers yields 19xx dates instead.",
    gen(rnd: Rnd): unknown {
      if (rnd.bool(0.4)) {
        const d: Date = new Date(0);
        d.setUTCFullYear(rnd.pick([1, 100, 500]));
        return d;
      }
      return new Date(rnd.pick([-1, -86400000, Date.UTC(1950, 0, 1), Date.UTC(1899, 11, 31), Date.UTC(1600, 5, 5)]));
    },
  },
  {
    id: "far-future",
    name: "Far-future and invalid dates",
    category: "date",
    tags: ["date", "future", "invalid"],
    trap: "Dates near the 275760 ceiling and Invalid Dates both stringify deceptively, so parsers that fall back to the current time hide the failure.",
    gen(rnd: Rnd): unknown {
      if (rnd.bool(0.2)) return new Date(NaN);
      const year: number = rnd.pick([2200, 2500, 9999, 275759, 275760]);
      return new Date(Date.UTC(year, rnd.int(0, 11), rnd.int(1, 28)));
    },
  },
  {
    id: "sparse-holes",
    name: "Arrays with holes",
    category: "array",
    tags: ["array", "holes"],
    trap: "Holes compare equal to undefined but are distinct to for-in loops, hasOwnProperty, and JSON serialization, so iteration styles disagree on the same array.",
    gen(rnd: Rnd): unknown {
      const len: number = rnd.int(5, 16);
      const a: any[] = new Array(len);
      for (let i = 0; i < rnd.int(1, 3); i++) a[rnd.int(0, len - 1)] = rnd.int(0, 999);
      return a;
    },
  },
  {
    id: "frozen-object",
    name: "Frozen object with thawed nested",
    category: "object",
    tags: ["object", "frozen"],
    trap: "Writes to a frozen object throw only in strict mode and fail silently otherwise, while the unfrozen nested object still mutates underneath.",
    gen(rnd: Rnd): unknown {
      return Object.freeze({ a: rnd.int(1, 9), b: { c: rnd.int(1, 9) } });
    },
  },
  {
    id: "getter-throws",
    name: "Throwing getter property",
    category: "object",
    tags: ["object", "getter", "throws"],
    trap: "Reading an enumerable property throws, so serializers, loggers, and deep-equality walkers that touch every key crash mid-traversal.",
    gen(rnd: Rnd): unknown {
      const o: Record<string, unknown> = { safe: rnd.int(1, 99) };
      Object.defineProperty(o, "boom", {
        get(): unknown {
          throw new Error("fuzzgen getter trap");
        },
        enumerable: true,
        configurable: true,
      });
      return o;
    },
  },
  {
    id: "symbol-keys",
    name: "Symbol-keyed object",
    category: "object",
    tags: ["object", "symbol"],
    trap: "Symbol keys are skipped by JSON.stringify and Object.keys but visible to Reflect.ownKeys, so serialization and enumeration see different objects.",
    gen(rnd: Rnd): unknown {
      const o: Record<string | symbol, unknown> = {};
      o[Symbol("x")] = rnd.int(0, 9);
      o[Symbol.for("y")] = rnd.int(0, 9);
      o.plain = rnd.str(3);
      return o;
    },
  },
  {
    id: "deep-nesting",
    name: "Deeply nested object",
    category: "object",
    tags: ["object", "deep"],
    trap: "Deeply nested objects overflow recursive walkers and JSON.stringify stack limits, so serialization crashes at a depth-dependent point.",
    gen(rnd: Rnd): unknown {
      const depth: number = rnd.int(8, 64);
      let node: Record<string, unknown> = { leaf: rnd.int(0, 999) };
      for (let i = 0; i < depth; i++) {
        const next: Record<string, unknown> = {};
        next[rnd.pick(["a", "b", "c"])] = node;
        node = next;
      }
      return node;
    },
  },
  {
    id: "wide-object",
    name: "Wide key-count object",
    category: "object",
    tags: ["object", "wide"],
    trap: "Hundreds of keys stress key-ordering assumptions and canonicalization, so sorted-key canonical JSON and insertion-order maps disagree.",
    gen(rnd: Rnd): unknown {
      const n: number = rnd.int(50, 300);
      const o: Record<string, unknown> = {};
      for (let i = 0; i < n; i++) o["k" + String(i)] = rnd.int(0, 99);
      return o;
    },
  },
  {
    id: "self-cycle",
    name: "Self-referencing structures",
    category: "object",
    tags: ["object", "cycle"],
    trap: "Self-referencing structures make JSON.stringify throw and naive deep-clone loop forever, so serialization must detect cycles it usually never sees.",
    gen(rnd: Rnd): unknown {
      const kind: number = rnd.int(0, 3);
      if (kind === 0) {
        const a: any[] = [rnd.int(0, 9)];
        a.push(a);
        return a;
      }
      if (kind === 1) {
        const o: Record<string, unknown> = { n: rnd.int(0, 9) };
        o.self = o;
        return o;
      }
      if (kind === 2) {
        const m: Map<unknown, unknown> = new Map<unknown, unknown>();
        m.set("self", m);
        return m;
      }
      const s: Set<unknown> = new Set<unknown>();
      s.add(s);
      return s;
    },
  },
  {
    id: "null-proto",
    name: "Null-prototype object",
    category: "object",
    tags: ["object", "prototype"],
    trap: "A null-prototype object has no toString, valueOf, or hasOwnProperty, so String coercion, concatenation, and inherited-method calls throw.",
    gen(rnd: Rnd): unknown {
      const o: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      o.a = rnd.int(1, 9);
      o.b = rnd.str(4);
      // own non-callable toString: String(o) then throws on coercion
      Object.defineProperty(o, "toString", { value: "not-a-function" });
      return o;
    },
  },
  {
    id: "mixed-array",
    name: "Mixed-kind array",
    category: "array",
    tags: ["array", "mixed"],
    trap: "An array of every primitive kind plus a function defeats type-narrowed ports and sorting, since comparators must handle incomparable pairs.",
    gen(rnd: Rnd): unknown {
      return [
        rnd.int(-100, 100),
        rnd.str(3),
        null,
        undefined,
        rnd.bool(),
        { x: rnd.int(0, 9) },
        (): number => rnd.int(0, 9),
        BigInt(rnd.int(1, 99)),
      ];
    },
  },
  {
    id: "long-array",
    name: "Long integer array",
    category: "array",
    tags: ["array", "large"],
    trap: "Tens of thousands of elements expose off-by-one and quadratic behavior, so length assumptions and per-element costs blow past limits.",
    gen(rnd: Rnd): unknown {
      const n: number = rnd.int(5000, 50000);
      const a: number[] = new Array<number>(n);
      for (let i = 0; i < n; i++) a[i] = rnd.int(-9, 9);
      return a;
    },
  },
  {
    id: "regex-backref",
    name: "Regex backreference sources",
    category: "regex",
    tags: ["regex", "backref"],
    trap: "Backreference sources that reference missing groups throw at RegExp construction, and ones that can match empty strings send backtracking engines looping.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["(a)(b)\\2\\1", "(a*)\\1", "()(?:\\1)", "\\1(a)", "(a)|(b)\\2", "(?:a)(b)\\2"]);
    },
  },
  {
    id: "regex-greedy",
    name: "Catastrophic regex sources",
    category: "regex",
    tags: ["regex", "backtracking"],
    trap: "Nested quantifier shapes are catastrophic backtracking bait, so compiling and running these sources hangs naive engines.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["a+.*", "(a+)+b", "<.*><.*>", "(a|a)+$", "(x+x+)+y", ".*.*.*b", "(.*)*"]);
    },
  },
  {
    id: "unicode-class-escape",
    name: "Unicode property escapes",
    category: "regex",
    tags: ["regex", "unicode"],
    trap: "Unicode property escapes require the u flag and newer engines, so the same source compiles in one parser and throws in another.",
    gen(rnd: Rnd): unknown {
      return rnd.pick(["\\p{L}", "\\p{Script=Greek}", "\\p{ASCII}", "\\p{Any}", "\\P{L}", "a\\p{L}+\\p{Nd}"]);
    },
  },
  {
    id: "arguments-like",
    name: "Arguments-shaped plain object",
    category: "misc",
    tags: ["misc", "arguments"],
    trap: "It quacks like legacy arguments but lacks callee and iterator behavior, so ports special-casing arguments misroute it while a mismatched length defeats count checks.",
    gen(rnd: Rnd): unknown {
      return { 0: "a", 1: "b", length: rnd.pick([0, 1, 2, 3, 5]) };
    },
  },
  {
    id: "csv-quoted",
    name: "Quoted CSV lines",
    category: "misc",
    tags: ["misc", "csv"],
    trap: "Quoted CSV fields hide commas, doubled quotes, and embedded newlines, so naive split-by-comma parsing sees a different number of columns.",
    gen(rnd: Rnd): unknown {
      return rnd.pick([
        'a,"b,c""d",e\n"f\ng"',
        '"a,b",c\n1,"2\n3"',
        'x,""y""",z\r\n"a,b"""',
        '"multi\nline","with ""quote""",and,commas',
      ]);
    },
  },
  {
    id: "markdown-injection",
    name: "Markdown/HTML injection strings",
    category: "misc",
    tags: ["misc", "markdown", "injection"],
    trap: "Markdown and HTML metacharacters survive escaping layers and re-render as links, tables, or script tags in generated docs.",
    gen(rnd: Rnd): unknown {
      const parts: string[] = [
        "[a](b)",
        "| a | b |",
        "*em*",
        "## heading",
        "<script>alert(1)</script>",
        "`code`",
        "> quote",
      ];
      return rnd.pick(parts) + (rnd.bool(0.3) ? " " + rnd.pick(parts) : "");
    },
  },
];
