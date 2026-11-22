/**
 * Case-input generator, mirroring rust-anything's generate_salted semantics
 * (harness.rs): a seeded RNG, a curated trap-string pool, JSON value pools,
 * and one-parameter-at-a-time semantic traps (numeric edges, empty arrays,
 * unicode traps). Inputs are arity-matched to the original function.
 */

export interface Rng {
  below(n: number): number;
}

/** xorshift-based deterministic RNG (32-bit state, good enough for case gen). */
export function makeRng(seedIn: number): Rng {
  let x = (seedIn | 1) >>> 0;
  return {
    below(n: number): number {
      x ^= x >>> 12;
      x = (x * 0x2545f491) % 0x100000000; // mix (avoid imul edge on odd seeds)
      x ^= x >>> 27;
      x = (x * 0x9e3779b1) % 0x100000000;
      return x % n;
    },
  };
}

/** FNV-1a-32 string hash folded into a seed (deterministic per function name). */
export function fnv(str: string, base = 0x9e3779b9): number {
  let h = base;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

// Curated pool adapted from rust-anything harness.rs STRINGS (lines 26-59).
export const STRINGS: string[] = [
  "", "a", "ab", "abc", "hello", "hello world", "Hello World", "HELLO", "  padded  ",
  "a.b.c", "ns:key.path", "a:b:c", ":", ".leading", "trailing.", "a..b", "src/a/b.ts",
  "./x/**/*.json", "key_name-1", "{name} has {count} items", "line1\nline2", "tab\tseparated",
  "ünïcödé", "straße", "İstanbul", "ΣΊΣΥΦΟΣ", "日本語のテキスト", "emoji 👍🏽 mix", "😀",
  "a😀b😀c", "e\u0301", "\uFEFFbom",
];

export const JSON_VALUES: any[] = [
  null, true, 0, "x", [], {}, { a: "b" }, { a: { b: "c" } }, ["a", 1],
];

export const INT_POOL: number[] = [0, 1, -1, 2, 7, 42, 100, -100, 255, 2147483647, -2147483648, 9007199254740991];
export const FLOAT_POOL: number[] = [0.5, -2.5, 42.0, 100.0, 1000.0, 1e6, 2147483648.0, 9007199254740992.0];
export const KEY_POOL: string[] = ["a", "b", "nav", "home", "title", "2", "10", "ünï", "😀", "a.b"];

// One-value-at-a-time semantic traps (subset of rust-anything trap_values).
export const STRING_TRAPS: string[] = [
  "héllo wörld", "👍🏽 thumbs", "日本語", "", "e\u0301", "İstanbul", "straße", "ılık ırmak",
  "👨\u200D👩\u200D👧 family", "a\u00A0b", "ΣΊΣΥΦΟΣ", "a😀b", "\uFEFFbom", "a²b x½ y①", "café\u0301 café",
];
export const INT_TRAPS: number[] = [-7, -1, 0, 2147483648, -2147483649, 9007199254740993];
export const FLOAT_TRAPS: number[] = [-7.5, 0.1, 0.30000000000000004, 1e21, 1e-7, 5e-324, 1.7976931348623157e308];
export const ARRAY_TRAPS: any[][] = [[], ["b", "a", "B", "é", "10", "9", "a"], [-7, 3, 0, -1]];

function pick<T>(rng: Rng, pool: T[]): T {
  return pool[rng.below(pool.length)];
}

function randomJson(rng: Rng, depth: number): any {
  const choice = rng.below(depth > 4 ? 4 : 8);
  switch (choice) {
    case 0: return pick(rng, INT_POOL);
    case 1: return pick(rng, FLOAT_POOL);
    case 2: return pick(rng, STRINGS);
    case 3: return rng.below(2) === 0;
    case 4: return null;
    case 5: {
      const obj: any = {};
      const n = rng.below(4);
      for (let i = 0; i < n; i++) obj[pick(rng, KEY_POOL)] = randomJson(rng, depth + 1);
      return obj;
    }
    case 6: {
      const arr: any[] = [];
      const n = rng.below(5);
      for (let i = 0; i < n; i++) arr.push(randomJson(rng, depth + 1));
      return arr;
    }
    default: return pick(rng, JSON_VALUES);
  }
}

/**
 * Type probes: before generating real inputs we PROBE the original with one
 * candidate value per position (string/number/boolean/array/object/null) and
 * keep the types that produce a successful call. This mirrors rust-anything's
 * type-directed `shaped` generation (85% well-typed args, 15% random JSON for
 * error paths) without needing a TS parser.
 */

export type ProbeType = "string" | "number" | "boolean" | "array" | "object" | "null";

export const PROBE_VALUES: { type: ProbeType; value: any }[] = [
  { type: "string", value: "probe-string" },
  { type: "number", value: 1 },
  { type: "boolean", value: true },
  { type: "array", value: [1] },
  { type: "object", value: { a: 1 } },
  { type: "null", value: null },
];

/** Base fills tried for the non-probed positions (most-benign first). */
export const PROBE_BASES: any[] = ["probe-string", 1, true, null];

/**
 * Probe cases: for each base fill, for each position, for each candidate
 * value — args = base everywhere except one position. The caller zips
 * results back by ORDER (driver preserves per-fn input order).
 */
export function probeInputs(fnName: string, arity: number): { fn: string; args: any[] }[] {
  const out: { fn: string; args: any[] }[] = [];
  if (arity === 0) return out;
  for (const base of PROBE_BASES) {
    for (let p = 0; p < arity; p++) {
      for (const cand of PROBE_VALUES) {
        const args = new Array(arity).fill(base);
        args[p] = cand.value;
        out.push({ fn: fnName, args });
      }
    }
  }
  return out;
}

const TYPED_POOLS: { [k in ProbeType]: any[] } = {
  string: STRINGS,
  number: INT_POOL.concat(FLOAT_POOL),
  boolean: [true, false],
  array: [[], [1, 2, 3], ["a", "b"], JSON_VALUES.filter((v) => Array.isArray(v))],
  object: [{}, { a: 1, b: "x" }, ...JSON_VALUES.filter((v) => v !== null && typeof v === "object" && !Array.isArray(v))],
  null: [null],
};

function typedValue(rng: Rng, types: ProbeType[]): any {
  if (!types || types.length === 0) return randomJson(rng, 0);
  const t = pick(rng, types);
  if (!(t in TYPED_POOLS)) return randomJson(rng, 0);
  return pick(rng, TYPED_POOLS[t]);
}

/** Generate `count` argument arrays using accepted per-position types. */
export function generateShaped(fnName: string, arity: number, types: ProbeType[][], count: number, salt = 0): any[][] {
  const rng = makeRng(fnv(fnName) ^ salt);
  const out: any[][] = [];
  const seen = new Set<string>();
  let attempts = 0;
  while (out.length < count && attempts < count * 20) {
    attempts++;
    const args: any[] = [];
    for (let p = 0; p < arity; p++) {
      // 85% well-typed, 15% random JSON (error paths) — like rust-anything's shaped()
      args.push(rng.below(20) < 17 && types[p] && types[p].length > 0 ? typedValue(rng, types[p]) : randomJson(rng, 0));
    }
    const key = safeStringify(args);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(args);
  }
  // typed traps: one parameter at a time with a trap of an ACCEPTED type
  if (salt === 0 && out.length > 0) {
    const base = out[0];
    for (let p = 0; p < Math.min(arity, 3); p++) {
      const accepted = types[p] ?? [];
      for (const t of accepted) {
        let traps: any[] = [];
        if (t === "string") traps = STRING_TRAPS;
        else if (t === "number") traps = INT_TRAPS.concat(FLOAT_TRAPS);
        else if (t === "array") traps = ARRAY_TRAPS;
        else if (t === "boolean") traps = [true, false];
        for (const trap of traps) {
          const c = base.slice();
          c[p] = trap;
          out.push(c);
        }
      }
    }
  }
  return out;
}

function safeStringify(v: any): string {
  try {
    return JSON.stringify(v, (_k, x) => {
      if (typeof x === "bigint") return { $bigint: String(x) };
      if (typeof x === "number" && !Number.isFinite(x)) return { $num: String(x) };
      return x;
    });
  } catch {
    return `unserializable-${Math.random()}`;
  }
}

/** Generate `count` argument arrays for one function, plus semantic traps. */
export function generateArgs(fnName: string, arity: number, count: number, salt = 0): any[][] {
  const rng = makeRng(fnv(fnName) ^ salt);
  const out: any[][] = [];
  const seen = new Set<string>();
  let attempts = 0;
  while (out.length < count && attempts < count * 20) {
    attempts++;
    const args: any[] = [];
    for (let p = 0; p < arity; p++) args.push(randomJson(rng, 0));
    const key = safeStringify(args);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(args);
  }
  if (out.length > 0 && arity > 0 && salt === 0) {
    const base = out[0];
    const trapSets: any[][] = [STRING_TRAPS, INT_TRAPS, FLOAT_TRAPS, ARRAY_TRAPS];
    for (const traps of trapSets) {
      for (const trap of traps) {
        for (let p = 0; p < Math.min(arity, 3); p++) {
          const c = base.slice();
          c[p] = trap;
          out.push(c);
        }
      }
    }
  }
  return out;
}
