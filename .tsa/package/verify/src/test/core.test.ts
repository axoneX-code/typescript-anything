/** Lexer, statistics, fuzz-generator, and feature-index tests. */

import { describe, it } from "../selftest";
import { tokenize, extractFunctions, fileFacts } from "../lexer";
import { quantile, welchTTest, mannWhitney, fnv1a32, canonicalJson, Mulberry32, iqrOutliers } from "../util";
import { FUZZ_GENERATORS } from "../fuzzgen";
import { featureIndex, mcpFeatureCount } from "../featureindex";

describe("lexer", () => {
  it("tokenizes strings, templates, comments, regex", (t) => {
    const src = [
      "// line comment",
      "const s = 'str\\n';",
      "const t = `tpl ${1 + 2} end`;",
      "/* block */",
      "const re = /ab+c/gi.test(s);",
      "const div = a / b / c;",
      "const n = 0xFf_1n;",
    ].join("\n");
    const toks = tokenize(src);
    const kinds = toks.map((x) => x.kind);
    t.ok(kinds.includes("str"), "string token");
    t.ok(kinds.includes("tpl"), "template token");
    t.ok(kinds.includes("comment"), "comment tokens");
    t.ok(kinds.some((k, i) => k === "regex" && toks[i].value.includes("ab+c")), "regex detected, not division");
    t.ok(kinds.some((k, i) => k === "punc" && toks[i].value === "/"), "division stays punctuation");
    t.ok(kinds.some((k, i) => k === "num" && toks[i].value.endsWith("n")), "bigint literal");
  });

  it("extracts functions with complexity facts", (t) => {
    const src = [
      "export function slugify(a, b) {",
      "  for (let i = 0; i < a.length; i++) {",
      "    if (a[i]) { b += a[i]; }",
      "  }",
      "  return b;",
      "}",
      "const helper = (x) => x * 2;",
    ].join("\n");
    const fns = extractFunctions(tokenize(src));
    const slug = fns.find((f) => f.name === "slugify");
    t.ok(slug !== undefined, "slugify found");
    t.ok(slug!.cyclomatic >= 3, `cyclomatic >= 3 (got ${slug!.cyclomatic})`);
    t.ok(slug!.params === 2, "params counted");
    t.ok(slug!.loops, "loops detected");
    t.ok(fns.some((f) => f.name === "helper" && f.kind === "arrow"), "arrow function found");
  });

  it("fileFacts flags eval/todo", (t) => {
    const facts = fileFacts("function f(x) { return eval(x); }\n// TODO: finish\n");
    t.ok(facts.hasEval, "eval detected");
    t.ok(facts.hasTodo, "TODO detected");
  });
});

describe("statistics", () => {
  it("quantiles", (t) => {
    t.near(quantile([1, 2, 3, 4, 5], 0.5), 3, 1e-12, "median odd");
    t.near(quantile([1, 2, 3, 4], 0.5), 2.5, 1e-12, "median even");
    t.near(quantile([10, 20, 30], 0.9), 28, 1e-12, "p90 interpolated");
  });

  it("welch t-test separates clear signals", (t) => {
    const a = [100, 101, 99, 100, 102, 98, 100, 100];
    const b = [50, 49, 51, 50, 52, 48, 50, 50];
    const res = welchTTest(a, b);
    t.ok(res.p < 0.001, `huge difference is significant (p=${res.p})`);
    const c = [100, 101, 99, 100, 102, 98, 100, 100];
    const d = [100, 101, 99, 100.5, 102, 98, 100, 100];
    const res2 = welchTTest(c, d);
    t.ok(res2.p > 0.05, `tiny difference is not significant (p=${res2.p})`);
  });

  it("mann-whitney rank test", (t) => {
    const a = [1, 2, 3, 4, 5];
    const b = [6, 7, 8, 9, 10];
    const res = mannWhitney(a, b);
    t.ok(res.p < 0.05, "rank test sees separation");
  });

  it("deterministic prng + fingerprints", (t) => {
    const r1 = new Mulberry32(42);
    const r2 = new Mulberry32(42);
    for (let i = 0; i < 100; i++) t.ok(r1.next() === r2.next(), "mulberry32 deterministic");
    t.eq(fnv1a32("hello"), fnv1a32("hello"), "fnv stable");
    t.ok(fnv1a32("hello") !== fnv1a32("hellp"), "fnv distinguishes");
  });

  it("canonical json sorts keys", (t) => {
    t.eq(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }), "canonical equality");
  });

  it("iqr outlier counting", (t) => {
    t.ok(iqrOutliers([1, 2, 3, 4, 5, 6, 7, 8, 100]) >= 1, "100 is an outlier");
  });
});

describe("fuzz generators", () => {
  it("all 60 generators produce deterministically", (t) => {
    t.eq(FUZZ_GENERATORS.length, 60, "exactly 60 generators");
    const ids = new Set(FUZZ_GENERATORS.map((g) => g.id));
    t.eq(ids.size, 60, "ids unique");
    const ser = (v: unknown): string => {
      try {
        const s = JSON.stringify(v);
        return s === undefined ? String(v) : s;
      } catch {
        return String(v);
      }
    };
    for (const g of FUZZ_GENERATORS) {
      const a = g.gen(new Mulberry32(7));
      const b = g.gen(new Mulberry32(7));
      t.eq(ser(a), ser(b), `${g.id} is seed-deterministic`);
      t.ok(a !== undefined, `${g.id} produces a value`);
    }
  });

  it("trap-laden values really are hostile", (t) => {
    const byId = (id: string) => FUZZ_GENERATORS.find((g) => g.id === id)!;
    const lone = byId("lone-surrogates").gen(new Mulberry32(1));
    t.ok(typeof lone === "string" && [...String(lone)].some((ch) => ch.length === 1 && ch.charCodeAt(0) >= 0xd800), "lone surrogate present");
    const nz = byId("neg-zero").gen(new Mulberry32(1));
    t.ok(typeof nz === "number", "neg-zero returns a number");
    const astral = byId("astral-emoji").gen(new Mulberry32(1));
    t.ok(typeof astral === "string" && String(astral).length !== [...String(astral)].length, "astral code points present");
    const sparse = byId("sparse-holes").gen(new Mulberry32(1)) as unknown[];
    t.ok(Array.isArray(sparse), "sparse holes returns array");
  });
});

describe("feature index", () => {
  it("counts 500+ features from code", (t) => {
    const idx = featureIndex();
    const total = idx.count + mcpFeatureCount();
    t.ok(total >= 500, `feature count >= 500 (got ${total})`);
    const ids = new Set(idx.features.map((x) => x.id));
    t.eq(ids.size, idx.features.length, "feature ids unique");
  });

  it("registries feed the index", (t) => {
    const idx = featureIndex();
    const cats = new Map(idx.categories.map((c) => [c.name, c.count]));
    t.ok((cats.get("fuzz") ?? 0) >= 60, "fuzz registry counted");
    t.ok((cats.get("gate") ?? 0) >= 40, "gate registry counted");
    t.ok((cats.get("codec") ?? 0) >= 24, "codec registry counted");
    t.ok((cats.get("doctor") ?? 0) >= 25, "doctor registry counted");
    t.ok((cats.get("renderer") ?? 0) >= 13, "renderer registry counted");
  });
});
