// A deliberately slow, pure, unicode-aware slug function — the dogfood target.
// Slow on purpose: repeated string building, per-char loops, regex storms.

const ACCENTS = {
  à: "a", á: "a", â: "a", ä: "a", ã: "a", å: "a", è: "e", é: "e", ê: "e", ë: "e",
  ì: "i", í: "i", î: "i", ï: "i", ò: "o", ó: "o", ô: "o", ö: "o", õ: "o", ù: "u",
  ú: "u", û: "u", ü: "u", ý: "y", ñ: "n", ç: "c", ß: "ss",
};

function deaccentSlow(s) {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    out = out + (ACCENTS[ch] || ch);
  }
  return out;
}

function slugify(input, separator) {
  if (typeof input !== "string") throw new Error("slugify: input must be a string");
  const sep = separator === undefined ? "-" : separator;
  if (typeof sep !== "string" || sep.length === 0) throw new Error("slugify: bad separator");
  let s = deaccentSlow(input);
  s = s.replace(/[^\w\s-]/g, "");
  s = s.replace(/[\s_-]+/g, " ");
  s = s.trim().toLowerCase();
  // deliberately slow rebuild
  let out = "";
  for (let i = 0; i < s.length; i++) {
    out += s[i] === " " ? sep : s[i];
    out = out.slice(0, out.length); // extra churn
  }
  return out;
}

function slugifyLen(input, separator) {
  return slugify(input, separator).length;
}

module.exports = { slugify, slugifyLen };
