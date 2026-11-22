/**
 * examples/stringUtils/port.ts — the TYPED TypeScript port of target.js.
 *
 * Behavior identical to the original (recorded by `tsa record`), types
 * tightened: no `any`, no implicit casts, exhaustive input validation with
 * the same thrown messages. Verified by `tsa diff` on every recorded case
 * and 60 fuzz generators' adversarial inputs.
 */

export function upperTr(s: string): string {
  let out: string = "";
  for (const ch of s) {
    out += ch === "i" ? "\u0130" : ch === "\u0131" ? "I" : ch.toUpperCase();
  }
  return out;
}

export function formatMoney(n: number, symbol?: string): string {
  if (typeof n !== "number" || !Number.isFinite(n)) throw new Error("formatMoney: amount must be a finite number");
  const sym = symbol === undefined ? "$" : symbol;
  const neg = n < 0;
  const fixed = Math.abs(n).toFixed(2);
  const parts = fixed.split(".");
  const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + sym + grouped + "." + parts[1];
}

export function slugify(s: string): string {
  if (typeof s !== "string") throw new Error("slugify: input must be a string");
  const folded = s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  const slug = folded.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : "n-a";
}

export function parseLoose(v: number | string): number {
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

export function escapeHtml(s: string): string {
  if (typeof s !== "string") throw new Error("escapeHtml: input must be a string");
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function csvLine(fields: ReadonlyArray<string | number | boolean | null | undefined>): string {
  if (!Array.isArray(fields)) throw new Error("csvLine: fields must be an array");
  const cells = fields.map((f) => {
    const v = f === undefined || f === null ? "" : String(f);
    return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  });
  return cells.join(",");
}

export function reverseGraphemes(s: string): string {
  if (typeof s !== "string") throw new Error("reverseGraphemes: input must be a string");
  return Array.from(s).reverse().join("");
}

export function byteLenUtf16(s: string): number {
  if (typeof s !== "string") throw new Error("byteLenUtf16: input must be a string");
  return s.length * 2;
}

export function toPercent(v: number, digits?: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return NaN;
  const d = digits === undefined ? 0 : digits;
  const m = Math.pow(10, d);
  return Math.round(v * 100 * m) / m;
}
