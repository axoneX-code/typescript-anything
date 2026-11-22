/**
 * lexer.ts — dependency-free TS/JS tokenizer + lightweight structure facts.
 *
 * A real (if small) lexer: comments, strings, template literals, regex
 * literals (division-vs-regex disambiguation), numbers (hex/oct/bin/sep/n),
 * identifiers, punctuation, braces depth. On top of it:
 *   - function spans (decl / arrow / method) with async/generator flags
 *   - cyclomatic complexity per function (if/for/while/case/catch/&&/||/?:)
 *   - max nesting depth, param counts, function length
 * The analyzer (analyze.ts) consumes these; gate rules consume complexity
 * facts for the port file.
 */

export type TokKind =
  | "id"
  | "kw"
  | "num"
  | "str"
  | "tpl"
  | "regex"
  | "punc"
  | "comment"
  | "eof";

export interface Tok {
  kind: TokKind;
  value: string;
  line: number;
  /** true when the token sits inside ${ } interpolation of a template (approximate) */
  brace: number;
}

const KEYWORDS = new Set([
  "async", "await", "break", "case", "catch", "class", "const", "continue", "debugger",
  "default", "delete", "do", "else", "enum", "export", "extends", "finally", "for", "function",
  "if", "implements", "import", "in", "instanceof", "interface", "let", "new", "private",
  "protected", "public", "return", "static", "super", "switch", "this", "throw", "try", "type",
  "typeof", "var", "void", "while", "with", "yield", "as", "satisfies", "readonly", "declare", "namespace", "module", "from", "of", "get", "set",
]);

const PUNCT3 = ["...", "===", "!==", "**=", "<<=", ">>=", "&&=", "||=", "??="];
const PUNCT2 = ["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "**", "<<", ">>", "=>"];

/** Tokenize TS/JS source. Never throws; unknown chars become punc tokens. */
export function tokenize(src: string): Tok[] {
  const toks: Tok[] = [];
  let i = 0;
  let line = 1;
  let brace = 0;
  const n = src.length;
  const prevSignificant = (): Tok | undefined => {
    for (let k = toks.length - 1; k >= 0; k--) {
      const t = toks[k];
      if (t.kind === "comment") continue;
      return t;
    }
    return undefined;
  };
  while (i < n) {
    const ch = src[i];
    // whitespace
    if (ch === "\n") {
      line++;
      i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      i++;
      continue;
    }
    // comments
    if (ch === "/" && src[i + 1] === "/") {
      const end = src.indexOf("\n", i);
      const stop = end === -1 ? n : end;
      toks.push({ kind: "comment", value: src.slice(i, stop), line, brace });
      i = stop;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      const body = src.slice(i, stop);
      for (const c of body) if (c === "\n") line++;
      toks.push({ kind: "comment", value: body, line, brace });
      i = stop;
      continue;
    }
    // strings
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n && src[j] !== ch) {
        if (src[j] === "\\") j++;
        if (src[j] === "\n") line++;
        j++;
      }
      j = Math.min(j + 1, n);
      toks.push({ kind: "str", value: src.slice(i, j), line, brace });
      i = j;
      continue;
    }
    // template literal (kept as ONE token; interpolation internals skipped — good enough for facts)
    if (ch === "`") {
      let j = i + 1;
      let depth = 0;
      while (j < n) {
        const cj = src[j];
        if (cj === "\\") {
          j += 2;
          continue;
        }
        if (cj === "\n") line++;
        if (cj === "$" && src[j + 1] === "{") {
          depth++;
          j += 2;
          continue;
        }
        if (cj === "}" && depth > 0) {
          depth--;
          j++;
          continue;
        }
        if (cj === "`" && depth === 0) {
          j++;
          break;
        }
        j++;
      }
      toks.push({ kind: "tpl", value: src.slice(i, j), line, brace });
      i = j;
      continue;
    }
    // numbers (hex/bin/oct/underscores/bigint-n)
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      let j = i;
      if (ch === "0" && /[xXbBoO]/.test(src[i + 1] ?? "")) {
        j = i + 2;
        while (j < n && /[0-9a-fA-F_]/.test(src[j])) j++;
      } else {
        while (j < n && /[0-9._]/.test(src[j])) j++;
        if (/[eE]/.test(src[j] ?? "") && /[0-9+-]/.test(src[j + 1] ?? "")) {
          j += 2;
          while (j < n && /[0-9]/.test(src[j])) j++;
        }
      }
      if (src[j] === "n") j++;
      toks.push({ kind: "num", value: src.slice(i, j), line, brace });
      i = j;
      continue;
    }
    // identifiers
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++;
      const value = src.slice(i, j);
      toks.push({ kind: KEYWORDS.has(value) ? "kw" : "id", value, line, brace });
      i = j;
      continue;
    }
    // regex vs division: a `/` starts a regex after ( = , [ ! & | ? { } ; : return typeof case in of instanceof new delete void throw do else => + - * / % < > ^ ~
    if (ch === "/") {
      const p = prevSignificant();
      const pval = p ? p.value : "";
      const isRegex =
        p === undefined ||
        p.kind === "punc" && !(")]".includes(pval)) ||
        (p.kind === "kw" && ["return", "typeof", "case", "in", "of", "instanceof", "new", "delete", "void", "throw", "do", "else"].includes(pval));
      if (isRegex) {
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          const cj = src[j];
          if (cj === "\\") {
            j += 2;
            continue;
          }
          if (cj === "[") inClass = true;
          else if (cj === "]") inClass = false;
          else if (cj === "\n") break;
          else if (cj === "/" && !inClass) {
            j++;
            break;
          }
          j++;
        }
        while (j < n && /[a-z]/.test(src[j])) j++;
        toks.push({ kind: "regex", value: src.slice(i, j), line, brace });
        i = j;
        continue;
      }
    }
    // punctuation
    const three = src.substr(i, 3);
    const two = src.substr(i, 2);
    if (PUNCT3.includes(three)) {
      toks.push({ kind: "punc", value: three, line, brace });
      i += 3;
      continue;
    }
    if (PUNCT2.includes(two)) {
      toks.push({ kind: "punc", value: two, line, brace });
      i += 2;
      continue;
    }
    if (ch === "{") {
      brace++;
      toks.push({ kind: "punc", value: "{", line, brace });
      i++;
      continue;
    }
    if (ch === "}") {
      brace = Math.max(0, brace - 1);
      toks.push({ kind: "punc", value: "}", line, brace });
      i++;
      continue;
    }
    toks.push({ kind: "punc", value: ch, line, brace });
    i++;
  }
  toks.push({ kind: "eof", value: "", line, brace });
  return toks;
}

// ---------------------------------------------------------------------------
// Structure facts on top of the tokenizer
// ---------------------------------------------------------------------------

export interface FnFacts {
  name: string;
  kind: "function" | "arrow" | "method";
  line: number;
  /** token index of the opening brace */
  bodyStart: number;
  bodyEnd: number;
  async: boolean;
  generator: boolean;
  params: number;
  /** statements-ish length = tokens between braces */
  lengthTokens: number;
  /** line span of the body (approximate) */
  lines: number;
  cyclomatic: number;
  nesting: number;
  loops: boolean;
  hasAwait: boolean;
  hasYield: boolean;
}

/** Extract function bodies with structural facts. Comments ignored. */
export function extractFunctions(toks: Tok[]): FnFacts[] {
  const out: FnFacts[] = [];
  const t = toks.filter((x) => x.kind !== "comment");
  for (let i = 0; i < t.length; i++) {
    let name = "anonymous";
    let kind: "function" | "arrow" | "method" = "function";
    let isAsync = false;
    let isGen = false;
    let j = i;
    if (t[j].kind === "kw" && t[j].value === "async") {
      isAsync = true;
      j++;
    }
    if (t[j].kind === "kw" && t[j].value === "function") {
      isGen = t[j + 1]?.value === "*";
      const nameTok = isGen ? t[j + 2] : t[j + 1];
      if (nameTok && (nameTok.kind === "id" || nameTok.kind === "kw")) name = nameTok.value;
      j = isGen ? j + 3 : j + 2;
    } else if (
      (t[i].kind === "id" || t[i].kind === "kw") &&
      (t[i].value === "get" || t[i].value === "set") &&
      t[i + 1]?.kind === "id" &&
      t[i + 2]?.value === "("
    ) {
      // class accessor
      name = t[i + 1].value;
      kind = "method";
      j = i + 2;
    } else if (t[i].kind === "id" && t[i + 1]?.value === "(" && t[i + 2]?.value === ")" ) {
      // method() { } inside a class — heuristic: id followed by () then {
      name = t[i].value;
      kind = "method";
      j = i + 1;
    } else if (t[i].kind === "id" && t[i + 1]?.value === "(" && t[i + 2]?.kind === "id" && t[i + 3]?.value === ")") {
      // method(a) { }
      name = t[i].value;
      kind = "method";
      j = i + 1;
    } else {
      // const name = (args) => {  |  export const name = function(...)
      let k = i;
      if (t[k].kind === "kw" && (t[k].value === "export" || t[k].value === "declare")) k++;
      if (t[k].kind === "kw" && (t[k].value === "const" || t[k].value === "let" || t[k].value === "var") && t[k + 1]?.kind === "id") {
        const cand = t[k + 1].value;
        let m = k + 2;
        if (t[m]?.value === ":" ) {
          while (m < t.length && t[m].value !== "=") m++;
        }
        if (t[m]?.value === "=") {
          if (t[m + 1]?.kind === "kw" && t[m + 1].value === "async") {
            isAsync = true;
            m++;
          }
          if (t[m + 1]?.kind === "kw" && t[m + 1].value === "function") {
            isGen = t[m + 2]?.value === "*";
            name = cand;
            kind = "function";
            j = m + 1;
          } else if (t[m + 1]?.value === "(" || (t[m + 1]?.kind === "id" && t[m + 2]?.value === "=>")) {
            // arrow function (typed or untyped): walk params to matching ')'
            name = cand;
            kind = "arrow";
            j = m + 1;
          }
        }
      }
    }
    if (j <= i) continue;
    // find parameter list then body brace
    if (t[j]?.value === "(") {
      let depth = 0;
      let commas = 0;
      let k = j;
      for (; k < t.length; k++) {
        if (t[k].value === "(") depth++;
        else if (t[k].value === ")") {
          depth--;
          if (depth === 0) break;
        } else if (t[k].value === "," && depth === 1) commas++;
      }
      // arrow: => { or => expr
      let arrow = false;
      let m = k + 1;
      while (m < t.length && [":", "id", "kw"].includes(t[m].kind)) m++; // return type annotation
      if (t[m]?.value === "=>") arrow = true;
      if (kind === "method") {
        // params counted anyway
        void arrow;
      }
      const params = depth === 0 ? (commas === 0 && t[j + 1]?.value === ")" ? 0 : commas + 1) : 0;
      // find body
      let b = m;
      if (arrow) b = m + 1;
      while (b < t.length && t[b].value !== "{" && t[b].kind !== "eof" && t[b].value !== ";" && t[b].value !== ",") b++;
      let expressionBody = false;
      let e: number;
      if (t[b]?.value !== "{") {
        if (!arrow) continue; // non-arrow without a block: not a function body
        // expression-bodied arrow: body runs until a top-level ; or terminator
        expressionBody = true;
        b = m + 1;
        let depth2 = 0;
        e = b;
        while (e < t.length && t[e].kind !== "eof") {
          const val = t[e].value;
          if (val === "(" || val === "[" || val === "{") depth2++;
          else if (val === ")" || val === "]" || val === "}") {
            if (depth2 === 0) break;
            depth2--;
          } else if (val === ";" && depth2 === 0) break;
          e++;
        }
        e = Math.max(b, e - 1);
      } else {
        // find matching brace
        let bd = 0;
        e = b;
        for (; e < t.length; e++) {
          if (t[e].value === "{") bd++;
          else if (t[e].value === "}") {
            bd--;
            if (bd === 0) break;
          }
        }
        if (e >= t.length) continue;
      }
      const body = expressionBody ? t.slice(b, e + 1) : t.slice(b + 1, e);
      out.push({
        name,
        kind,
        line: t[i].line,
        bodyStart: b,
        bodyEnd: e,
        async: isAsync,
        generator: isGen,
        params,
        lengthTokens: body.length,
        lines: body.length > 0 ? t[e].line - t[b].line : 0,
        cyclomatic: complexityOfTokens(body) ,
        nesting: nestingOfTokens(body),
        loops: body.some((x) => x.kind === "kw" && ["for", "while", "do"].includes(x.value)),
        hasAwait: body.some((x) => x.kind === "kw" && x.value === "await"),
        hasYield: body.some((x) => x.kind === "kw" && x.value === "yield"),
      });
    }
  }
  // dedupe by name+line
  const seen = new Set<string>();
  return out.filter((f) => {
    const k = f.name + ":" + f.line;
    if (seen.has(k) || f.name === "anonymous") return false;
    seen.add(k);
    return true;
  });
}

function complexityOfTokens(body: Tok[]): number {
  let c = 1;
  for (const t of body) {
    if (t.kind === "kw" && ["if", "for", "while", "case", "catch", "do"].includes(t.value)) c++;
    else if (t.kind === "punc" && ["&&", "||", "??", "?"].includes(t.value)) c++;
    else if (t.kind === "regex" && /\?|\|/.test(t.value)) c++;
  }
  return c;
}

function nestingOfTokens(body: Tok[]): number {
  let depth = 0;
  let max = 0;
  for (const t of body) {
    if (t.value === "{" || t.value === "(" || t.value === "[") {
      depth++;
      max = Math.max(max, depth);
    } else if (t.value === "}" || t.value === ")" || t.value === "]") {
      depth = Math.max(0, depth - 1);
    }
  }
  return max;
}

/** Aggregate facts for one file: max complexity, max nesting, fn count, total fn lines. */
export function fileFacts(src: string): {
  functions: number;
  maxCyclomatic: number;
  maxNesting: number;
  maxParams: number;
  maxFnLines: number;
  hasEval: boolean;
  hasWith: boolean;
  hasTodo: boolean;
} {
  const toks = tokenize(src);
  const fns = extractFunctions(toks);
  const code = toks.filter((t) => t.kind !== "comment");
  return {
    functions: fns.length,
    maxCyclomatic: fns.reduce((m, f) => Math.max(m, f.cyclomatic), 0),
    maxNesting: fns.reduce((m, f) => Math.max(m, f.nesting), 0),
    maxParams: fns.reduce((m, f) => Math.max(m, f.params), 0),
    maxFnLines: fns.reduce((m, f) => Math.max(m, f.lines), 0),
    hasEval: code.some((t) => t.kind === "id" && (t.value === "eval" || t.value === "Function")) && code.some((t) => t.value === "("),
    hasWith: code.some((t) => t.kind === "kw" && t.value === "with"),
    hasTodo: toks.some((t) => t.kind === "comment" && /TODO|FIXME|HACK|XXX/i.test(t.value)),
  };
}
