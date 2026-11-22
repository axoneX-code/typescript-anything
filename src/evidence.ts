/**
 * evidence.ts — rea-style evidence discipline for ports.
 *
 *   tsa evidence add <port> --statement "..." --confidence observed \
 *        --authority "diff 200/200" --loc cases.jsonl [--kind diff] [--limit "..."]
 *   tsa evidence list [<port>] [--json]
 *   tsa evidence unknowns add <port> --question "..." --why "..."
 *   tsa evidence unknowns list|resolve <id>
 *   tsa evidence verify
 *
 * Records carry confidence grades (observed > derived > inferred), an
 * authority (what produced the claim), locations (files that back it), and
 * limitations. The unknowns ledger makes "we don't know yet" a first-class
 * artifact instead of silent hand-waving. The gate's evidence-complete rule
 * consumes both.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { resolvePortDir, listPortIds, readJsonlSync, appendJsonlSync, writeJsonl, sha256Hex, nowIso, readMeta, term } from "./util.js";
import type { EvidenceRecord, UnknownRecord, Confidence } from "./contracts.js";
import { audit } from "./stateaudit.js";

function evidencePath(portDir: string): string {
  return path.join(portDir, "evidence.jsonl");
}

function unknownsPath(portDir: string): string {
  return path.join(portDir, "unknowns.jsonl");
}

const CONFIDENCES: Confidence[] = ["observed", "derived", "inferred"];

function readEvidence(portDir: string): EvidenceRecord[] {
  return fs.existsSync(evidencePath(portDir)) ? (readJsonlSync(evidencePath(portDir)) as EvidenceRecord[]) : [];
}

function readUnknowns(portDir: string): UnknownRecord[] {
  return fs.existsSync(unknownsPath(portDir)) ? (readJsonlSync(unknownsPath(portDir)) as UnknownRecord[]) : [];
}

function targetPortDir(port: string | undefined): string {
  if (!port) throw new Error("evidence add needs a port id");
  return resolvePortDir(port);
}

export function cmdEvidenceAdd(opts: { port: string; statement: string; confidence?: string; authority?: string; kind?: string; locations?: string[]; limitations?: string[]; json?: boolean }): any {
  const portDir = targetPortDir(opts.port);
  const confidence = (opts.confidence ?? "observed") as Confidence;
  if (!CONFIDENCES.includes(confidence)) throw new Error(`confidence must be one of ${CONFIDENCES.join(" | ")} (got ${confidence})`);
  if (!opts.statement.trim()) throw new Error("--statement must be non-empty");
  const rec: EvidenceRecord = {
    id: "ev-" + sha256Hex(JSON.stringify({ s: opts.statement, c: confidence, a: opts.authority })).slice(0, 12),
    unit: path.basename(portDir),
    kind: opts.kind ?? "behavior",
    confidence,
    statement: opts.statement,
    authority: opts.authority ?? "cli",
    locations: opts.locations ?? [],
    limitations: opts.limitations ?? [],
    createdAt: nowIso(),
  };
  appendJsonlSync(evidencePath(portDir), [rec]);
  audit(process.cwd(), [{ action: "evidence-add", target: rec.unit ?? "", detail: `${confidence}: ${opts.statement.slice(0, 80)}` }]);
  const out = { added: rec.id, unit: rec.unit, confidence };
  if (!opts.json) console.log(`evidence: added ${rec.id} (${confidence}) to ${rec.unit}`);
  return out;
}

export function cmdEvidenceList(opts: { port?: string; json?: boolean }): any {
  const ids = opts.port ? [opts.port] : listPortIds();
  const rows: (EvidenceRecord & { portDir: string })[] = [];
  for (const id of ids) {
    try {
      const portDir = resolvePortDir(id);
      for (const r of readEvidence(portDir)) rows.push({ ...r, portDir: id });
    } catch {
      /* skip broken meta */
    }
  }
  if (!opts.json) {
    for (const r of rows) {
      const grade = r.confidence === "observed" ? term.ok(r.confidence) : r.confidence === "derived" ? term.info(r.confidence) : term.warn(r.confidence);
      console.log(`  ${r.id}  ${grade}  ${r.unit ?? ""}  ${r.statement.slice(0, 90)}`);
      if (r.limitations.length) console.log(`      limitation: ${r.limitations[0].slice(0, 90)}`);
    }
    if (rows.length === 0) console.log("  (no evidence recorded)");
  }
  return { count: rows.length, rows };
}

export function cmdUnknownsAdd(opts: { port: string; question: string; why?: string; json?: boolean }): any {
  const portDir = targetPortDir(opts.port);
  if (!opts.question.trim()) throw new Error("--question must be non-empty");
  const rec: UnknownRecord = {
    id: "unk-" + sha256Hex(opts.question).slice(0, 10),
    question: opts.question,
    why: opts.why ?? "not yet investigated",
    openedAt: nowIso(),
  };
  appendJsonlSync(unknownsPath(portDir), [rec]);
  audit(process.cwd(), [{ action: "unknowns-add", target: path.basename(portDir), detail: opts.question.slice(0, 80) }]);
  const out = { added: rec.id, question: rec.question };
  if (!opts.json) console.log(`unknowns: opened ${rec.id}: ${opts.question}`);
  return out;
}

export function cmdUnknownsList(opts: { json?: boolean }): any {
  const ids = listPortIds();
  const rows: (UnknownRecord & { port: string })[] = [];
  for (const id of ids) {
    try {
      const portDir = resolvePortDir(id);
      for (const r of readUnknowns(portDir)) rows.push({ ...r, port: id });
    } catch {
      /* skip */
    }
  }
  const open = rows.filter((r) => !r.resolvedAt);
  if (!opts.json) {
    for (const r of open) console.log(`  ${r.id}  ${r.port}  ${r.question.slice(0, 90)}`);
    if (open.length === 0) console.log("  (no open unknowns)");
  }
  return { open: open.length, total: rows.length, rows };
}

export function cmdUnknownsResolve(opts: { id: string; json?: boolean }): any {
  const ids = listPortIds();
  for (const id of ids) {
    try {
      const portDir = resolvePortDir(id);
      const rows = readUnknowns(portDir);
      const idx = rows.findIndex((r) => r.id === opts.id);
      if (idx === -1) continue;
      rows[idx].resolvedAt = nowIso();
      writeJsonl(unknownsPath(portDir), rows);
      audit(process.cwd(), [{ action: "unknowns-resolve", target: id, detail: opts.id }]);
      if (!opts.json) console.log(`unknowns: resolved ${opts.id} (${id})`);
      return { resolved: opts.id, port: id };
    } catch {
      /* skip */
    }
  }
  throw new Error(`unknown id: ${opts.id}`);
}

/** Schema check used by doctor + `evidence verify`. */
export function cmdEvidenceVerify(opts: { json?: boolean } = {}): any {
  const problems: string[] = [];
  let records = 0;
  let unknownsOpen = 0;
  for (const id of listPortIds()) {
    try {
      const portDir = resolvePortDir(id);
      for (const r of readEvidence(portDir)) {
        records++;
        if (!r.id || !r.statement || !r.authority) problems.push(`${id}/${r.id ?? "?"}: missing id/statement/authority`);
        if (!CONFIDENCES.includes(r.confidence)) problems.push(`${id}/${r.id}: bad confidence ${r.confidence}`);
      }
      for (const u of readUnknowns(portDir)) {
        if (!u.resolvedAt) unknownsOpen++;
        if (!u.id || !u.question) problems.push(`${id}: malformed unknown ${u.id ?? "?"}`);
      }
    } catch (e: any) {
      problems.push(`${id}: ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
  const ok = problems.length === 0;
  if (!opts.json) {
    console.log(`evidence verify: ${ok ? term.ok("PASS") : term.err("FAIL")}  ${records} records, ${unknownsOpen} open unknowns`);
    for (const p of problems) console.log(`  ${p}`);
  }
  if (!ok && !opts.json) process.exitCode = 1;
  return { ok, records, unknownsOpen, problems };
}

/** Counts for the report doc. */
export function evidenceCounts(portDir: string): { evidence: number; unknowns: number } {
  return { evidence: readEvidence(portDir).length, unknowns: readUnknowns(portDir).filter((u) => !u.resolvedAt).length };
}
