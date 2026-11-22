// examples/stringUtils — the ORIGINAL (plain, untyped JavaScript).
// Deliberately quirky, unicode-heavy logic: every function is a trap field
// for naive ports (Turkish casing, astral graphemes, UTF-16 lengths, CSV
// quoting, float rounding). tsa record captures this file's behavior; the
// TypeScript port in port.ts must replay it byte-for-byte.

"use strict";

function upperTr(s) {
  // Turkish-aware uppercase: dotted i -> I with dot, dotless i -> plain I.
  let out = "";
  for (const ch of s) {
    out += ch === "i" ? "\u0130" : ch === "\u0131" ? "I" : ch.toUpperCase();
  }
  return out;
}

function formatMoney(n, symbol) {
  if (typeof n !== "number" || !isFinite(n)) throw new Error("formatMoney: amount must be a finite number");
  const sym = symbol === undefined ? "$" : symbol;
  const neg = n < 0;
  const fixed = Math.abs(n).toFixed(2);
  const parts = fixed.split(".");
  const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + sym + grouped + "." + parts[1];
}

function slugify(s) {
  if (typeof s !== "string") throw new Error("slugify: input must be a string");
  const folded = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const slug = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "n-a";
}

function parseLoose(v) {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return NaN;
  let t = v.trim();
  let neg = false;
  if (/^\(.*\)$/.test(t)) {
    neg = true;
    t = t.slice(1, -1);
  }
  t = t.replace(/[$,\s]/g, "");
  if (t === "" || t === "-" || t === ".") return NaN;
  const n = Number(t);
  return neg ? -n : n;
}

function escapeHtml(s) {
  if (typeof s !== "string") throw new Error("escapeHtml: input must be a string");
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function csvLine(fields) {
  if (!Array.isArray(fields)) throw new Error("csvLine: fields must be an array");
  const cells = fields.map(function (f) {
    const v = f === undefined || f === null ? "" : String(f);
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  });
  return cells.join(",");
}

function reverseGraphemes(s) {
  if (typeof s !== "string") throw new Error("reverseGraphemes: input must be a string");
  return Array.from(s).reverse().join("");
}

function byteLenUtf16(s) {
  if (typeof s !== "string") throw new Error("byteLenUtf16: input must be a string");
  // UTF-16 code units x 2 — surrogates are 2 units (4 bytes), not 1 unit.
  return s.length * 2;
}

function toPercent(v, digits) {
  if (typeof v !== "number" || !isFinite(v)) return NaN;
  const d = digits === undefined ? 0 : digits;
  const m = Math.pow(10, d);
  return Math.round(v * 100 * m) / m;
}

module.exports = {
  upperTr,
  formatMoney,
  slugify,
  parseLoose,
  escapeHtml,
  csvLine,
  reverseGraphemes,
  byteLenUtf16,
  toPercent,
};
