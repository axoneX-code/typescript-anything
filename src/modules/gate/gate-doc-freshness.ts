import { statSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * gate-doc-freshness — docs vs code freshness. Counts the real module and
 * feature inventory from src/modules (features are the only objects that
 * declare a FeatureKind `kind:`), compares every numeric claim in README,
 * docs/FEATURES.md, and docs/QUICKSTART.md against that inventory, and
 * flags documentation older than the newest source file. Drift is a warn,
 * never a silent pass — stale numbers are lies with a timestamp.
 */

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

const FEATURE_KIND = /kind:\s*'(?:command|check|transform|codec|report|adapter|corpus|hook|analyzer|utility|generator|policy|detector)'/g;

interface Inventory { modules: number; features: number; }

function inventory(gctx: GateContext): Inventory | null {
  const files = gctx.listFiles('src/modules', (rel) => /\.ts$/.test(rel));
  if (files.length === 0) return null;
  let features = 0;
  for (const f of files) {
    const text = gctx.readFileText(f);
    if (text === null) continue;
    for (const _m of text.matchAll(FEATURE_KIND)) features++;
  }
  return { modules: files.length, features };
}

function claims(text: string, docRel: string): Array<{ where: string; label: string; claimed: number }> {
  const out: Array<{ where: string; label: string; claimed: number }> = [];
  const badge = /features-(\d+)-[0-9a-f]{6}\.svg/i.exec(text);
  if (badge !== null) out.push({ where: 'badge', label: 'features', claimed: Number(badge[1]) });
  const pair = /(\d+)\s*modules?\s*\/\s*(\d+)\s*machine-counted features/i.exec(text);
  if (pair !== null) {
    out.push({ where: 'text', label: 'modules', claimed: Number(pair[1]) });
    out.push({ where: 'text', label: 'features', claimed: Number(pair[2]) });
  }
  if (docRel === 'docs/QUICKSTART.md') {
    const qk = /(\d+)\s+modules.*?(\d+)\s+features/i.exec(text);
    if (qk !== null) {
      out.push({ where: 'quickstart', label: 'modules', claimed: Number(qk[1]) });
      out.push({ where: 'quickstart', label: 'features', claimed: Number(qk[2]) });
    }
  }
  return out;
}

function mtimeMs(gctx: GateContext, rel: string): number | null {
  try {
    return statSync(path.join(gctx.projectRoot, rel)).mtimeMs;
  } catch {
    return null;
  }
}

const m: Module = {
  id: 'gate-doc-freshness',
  name: 'Docs Freshness Gate',
  category: 'gate',
  description: 'Counts the real module/feature inventory from source and checks every numeric claim in README, docs/FEATURES.md, and docs/QUICKSTART.md against it, plus a docs-older-than-code staleness flag.',
  keywords: ['docs', 'freshness', 'drift', 'readme', 'features', 'gate'],
  features: [
    { id: 'gate-doc-freshness:features-doc', name: 'Features doc check', description: 'docs/FEATURES.md headline and per-category counts are compared against the live module and feature inventory counted from src/modules.', kind: 'check' },
    { id: 'gate-doc-freshness:readme-counts', name: 'Readme counts', description: 'The README badge and module/feature sentences are parsed and diffed against the same inventory — marketing numbers must match reality.', kind: 'check' },
    { id: 'gate-doc-freshness:drift', name: 'Drift report', description: 'Every mismatch is reported as claim vs actual with the document it lives in — regeneration commands are suggested per file.', kind: 'check' },
    { id: 'gate-doc-freshness:stale', name: 'Staleness flag', description: 'Documentation whose mtime predates the newest source file is flagged stale even when its numbers happen to match.', kind: 'check' },
  ],
  register(ctx) {
    const freshnessCheck: GateCheck = {
      id: 'gate-doc-freshness:run',
      name: 'Docs freshness run',
      severity: 'warn',
      description: 'Compares documented module/feature counts against the source inventory and flags stale or drifted documentation.',
      run(gctx: GateContext): CheckResult {
        const id = 'gate-doc-freshness:run';
        try {
          const inv = inventory(gctx);
          if (inv === null) return res(id, 'skip', 'warn', 'no src/modules files — inventory empty, freshness not measurable', []);
          const drift: string[] = [];
          const docs = [
            { rel: 'README.md', text: gctx.readFileText('README.md') },
            { rel: 'docs/FEATURES.md', text: gctx.readFileText('docs/FEATURES.md') },
            { rel: 'docs/QUICKSTART.md', text: gctx.readFileText('docs/QUICKSTART.md') },
          ];
          let checked = 0;
          for (const doc of docs) {
            if (doc.text === null) continue;
            checked++;
            for (const c of claims(doc.text, doc.rel)) {
              const actual = c.label === 'modules' ? inv.modules : inv.features;
              if (c.claimed !== actual) {
                drift.push(`${doc.rel} ${c.where}: claims ${c.claimed} ${c.label}, actual is ${actual} — regenerate (npm run features-doc / gen-module-index)`);
              }
            }
            if (doc.rel === 'docs/FEATURES.md') {
              const headings = [...doc.text.matchAll(/^### `([a-z0-9-]+)`$/gm)].length;
              if (headings !== inv.modules) {
                drift.push(`docs/FEATURES.md: ${headings} module sections documented vs ${inv.modules} module files — ${Math.abs(inv.modules - headings)} undocumented`);
              }
              for (const cat of doc.text.matchAll(/^## (\w+) \((\d+) modules, (\d+) features\)$/gm)) {
                const files = gctx.listFiles(`src/modules/${cat[1]}`, (rel) => /\.ts$/.test(rel));
                if (files.length !== Number(cat[2])) {
                  drift.push(`docs/FEATURES.md category ${cat[1]}: claims ${cat[2]} modules, actual ${files.length}`);
                  break; // one category drift line is enough to demand regeneration
                }
              }
            }
          }
          if (checked === 0) return res(id, 'warn', 'warn', 'no README/docs/FEATURES.md/docs/QUICKSTART.md found — nothing to freshness-check', []);
          // stale: newest source vs newest doc mtimes
          const sourceFiles = gctx.listFiles('src/modules', (rel) => /\.ts$/.test(rel));
          let newestSrc = 0;
          for (const f of sourceFiles) {
            const ms = mtimeMs(gctx, f);
            if (ms !== null && ms > newestSrc) newestSrc = ms;
          }
          for (const doc of docs) {
            if (doc.text === null) continue;
            const ms = mtimeMs(gctx, doc.rel);
            if (ms !== null && newestSrc > ms) {
              drift.push(`${doc.rel} is older than the newest src/modules file — regenerate before release (stale)`);
              break; // one staleness line suffices
            }
          }
          const summary = `inventory: ${inv.modules} modules / ${inv.features} features; ${checked} docs checked`;
          if (drift.length > 0) {
            return res(id, 'warn', 'warn', `${drift.length} freshness findings — docs claim stale numbers`, drift.slice(0, 10));
          }
          return res(id, 'pass', 'warn', `${summary}; all claims match, docs newer than sources`, []);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    try {
      ctx.registerCheck(freshnessCheck);
    } catch (err) {
      ctx.log.warn(`gate-doc-freshness: check skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
