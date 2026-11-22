/**
 * casescmd.ts — inspect and manage the recorded behavior corpus.
 *
 *   tsa cases list <id> [--fn name] [--limit 20] [--errors]
 *   tsa cases stats <id>
 *   tsa cases dedupe <id> [--apply]
 *   tsa cases merge <id> <other.jsonl> [--apply]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePortDir, readJsonlSync, writeJsonl, readMeta, fnv1a32, term, table } from "./util.js";
import { audit } from "./stateaudit.js";

function casesFile(portDir: string): string {
  return path.join(portDir, "cases.jsonl");
}

function load(portId: string): { portDir: string; rows: any[] } {
  const portDir = resolvePortDir(portId);
  const f = casesFile(portDir);
  if (!fs.existsSync(f)) throw new Error(`no cases.jsonl in ${portDir}; run tsa record first`);
  return { portDir, rows: readJsonlSync(f) };
}

export function cmdCasesList(opts: { port: string; fn?: string; limit?: number; errors?: boolean; json?: boolean }): any {
  const { portDir, rows } = load(opts.port);
  let view = rows;
  if (opts.fn) view = view.filter((r) => r.fn === opts.fn);
  if (opts.errors) view = view.filter((r) => r.error !== undefined || r.missing);
  const limited = view.slice(0, opts.limit ?? 20);
  if (!opts.json) {
    for (const r of limited) {
      const args = JSON.stringify(r.args ?? []).slice(0, 90);
      const res = r.ok !== undefined ? term.ok("ok ") + JSON.stringify(r.ok).slice(0, 70) : r.error !== undefined ? term.warn("err") + " " + String(r.error).slice(0, 70) : term.err("missing");
      console.log(`  ${String(r.fn).padEnd(24)} ${args}`);
      console.log(`  ${"".padEnd(24)} -> ${res}`);
    }
    console.log(term.dim(`  ${view.length} cases shown ${limited.length} (${rows.length} total in ${path.basename(portDir)})`));
  }
  return { total: rows.length, shown: limited.length, cases: limited };
}

export function cmdCasesStats(opts: { port: string; json?: boolean }): any {
  const { portDir, rows } = load(opts.port);
  const byFn = new Map<string, { total: number; ok: number; err: number; missing: number }>();
  for (const r of rows) {
    const cur = byFn.get(r.fn) ?? { total: 0, ok: 0, err: 0, missing: 0 };
    cur.total++;
    if (r.ok !== undefined) cur.ok++;
    else if (r.error !== undefined) cur.err++;
    else cur.missing++;
    byFn.set(r.fn, cur);
  }
  const unique = new Set(rows.map((r) => fnv1a32(JSON.stringify(r.args)))).size;
  const dupes = rows.length - unique;
  const stats = { port: path.basename(portDir), total: rows.length, unique, dupes, byFn: Object.fromEntries(byFn) };
  if (!opts.json) {
    const rows2: (string | number)[][] = [["fn", "total", "ok", "err", "missing"]];
    for (const [fn, s] of byFn) rows2.push([fn, s.total, s.ok, s.err, s.missing]);
    console.log(`cases: ${rows.length} total, ${unique} unique${dupes ? `, ${dupes} duplicates (tsa cases dedupe ${opts.port})` : ""}`);
    console.log(table(rows2, { header: true }));
  }
  return stats;
}

export function cmdCasesDedupe(opts: { port: string; apply?: boolean; json?: boolean }): any {
  const { portDir, rows } = load(opts.port);
  const seen = new Set<string>();
  const kept: any[] = [];
  const dupes: any[] = [];
  for (const r of rows) {
    const key = fnv1a32(JSON.stringify([r.fn, r.args]));
    if (seen.has(key)) {
      dupes.push(r);
      continue;
    }
    seen.add(key);
    kept.push(r);
  }
  if (opts.apply && dupes.length > 0) {
    writeJsonl(casesFile(portDir), kept);
    audit(process.cwd(), [{ action: "cases-dedupe", target: path.basename(portDir), detail: `removed ${dupes.length} duplicates` }]);
  }
  const out = { port: path.basename(portDir), before: rows.length, after: kept.length, removed: dupes.length, applied: !!opts.apply && dupes.length > 0 };
  if (!opts.json) console.log(`dedupe: ${rows.length} -> ${kept.length} (${dupes.length} duplicates${opts.apply ? " removed" : " — pass --apply to write"})`);
  return out;
}

export function cmdCasesMerge(opts: { port: string; other: string; apply?: boolean; json?: boolean }): any {
  const { portDir, rows } = load(opts.port);
  const otherPath = path.resolve(opts.other);
  if (!fs.existsSync(otherPath)) throw new Error(`not found: ${otherPath}`);
  const otherRows = readJsonlSync(otherPath);
  for (const r of otherRows) {
    if (typeof r.fn !== "string" || !Array.isArray(r.args) || (r.ok === undefined && r.error === undefined)) {
      throw new Error(`bad cases line in ${otherPath}: ${JSON.stringify(r).slice(0, 100)}`);
    }
  }
  const seen = new Set(rows.map((r) => fnv1a32(JSON.stringify([r.fn, r.args]))));
  const fresh = otherRows.filter((r) => !seen.has(fnv1a32(JSON.stringify([r.fn, r.args]))));
  if (opts.apply && fresh.length > 0) {
    const merged = [...rows, ...fresh];
    writeJsonl(casesFile(portDir), merged);
    audit(process.cwd(), [{ action: "cases-merge", target: path.basename(portDir), detail: `merged ${fresh.length} from ${path.basename(otherPath)}` }]);
  }
  const out = { port: path.basename(portDir), from: otherPath, incoming: otherRows.length, fresh: fresh.length, applied: !!opts.apply && fresh.length > 0 };
  if (!opts.json) console.log(`merge: ${otherRows.length} incoming, ${fresh.length} new${opts.apply ? " (written)" : " — pass --apply to write"}`);
  return out;
}
