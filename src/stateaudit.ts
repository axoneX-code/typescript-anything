/**
 * stateaudit.ts — global state + hash-chained append-only audit trail.
 *
 * .tsa/state.json   : units, switches, canary, counters (atomic writes)
 * .tsa/audit.jsonl  : every meaningful transition, each row carrying
 *                     prevHash + hash = sha256(prevHash + row) — a tamper-evident
 *                     chain in the spirit of rea's evidence discipline.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { tsaRoot, readJsonSync, writeJsonAtomic, appendJsonlSync, readJsonlSync, sha256Hex, nowIso } from "./util.js";

export interface UnitState {
  id: string;
  enabled: boolean;
  canaryPct: number;
  lastDiff: { passed: number; total: number; at: string } | null;
  lastGate: { passed: boolean; at: string } | null;
  lastBench: { geoSpeedup: number; at: string } | null;
  failStreak: number;
  fileShaBeforeEnable?: string;
}

export interface GlobalState {
  version: number;
  createdAt: string;
  updatedAt: string;
  units: Record<string, UnitState>;
  counters: { record: number; diff: number; gate: number; enable: number; disable: number; verify: number; fuzz: number; bench: number };
}

export function statePath(cwd: string = process.cwd()): string {
  return path.join(tsaRoot(cwd), "state.json");
}

export function auditPath(cwd: string = process.cwd()): string {
  return path.join(tsaRoot(cwd), "audit.jsonl");
}

export function readState(cwd: string = process.cwd()): GlobalState {
  const p = statePath(cwd);
  const base: GlobalState = {
    version: 2,
    createdAt: nowIso(),
    updatedAt: nowIso(),
    units: {},
    counters: { record: 0, diff: 0, gate: 0, enable: 0, disable: 0, verify: 0, fuzz: 0, bench: 0 },
  };
  if (!fs.existsSync(p)) return base;
  const parsed = readJsonSync(p);
  if (!parsed || typeof parsed !== "object") return base;
  return {
    version: parsed.version ?? 2,
    createdAt: parsed.createdAt ?? base.createdAt,
    updatedAt: nowIso(),
    units: parsed.units ?? {},
    counters: Object.assign(base.counters, parsed.counters ?? {}),
  };
}

export function writeState(cwd: string, state: GlobalState): void {
  state.updatedAt = nowIso();
  writeJsonAtomic(statePath(cwd), state);
}

export function updateUnit(cwd: string, id: string, patch: Partial<UnitState>): UnitState {
  const state = readState(cwd);
  const cur: UnitState =
    state.units[id] ?? { id, enabled: false, canaryPct: 100, lastDiff: null, lastGate: null, lastBench: null, failStreak: 0 };
  const next = Object.assign(cur, patch);
  next.id = id;
  state.units[id] = next;
  writeState(cwd, state);
  return next;
}

export function bumpCounter(cwd: string, key: keyof GlobalState["counters"]): void {
  const state = readState(cwd);
  state.counters[key] = (state.counters[key] ?? 0) + 1;
  writeState(cwd, state);
}

// ---------------------------------------------------------------------------
// Audit chain
// ---------------------------------------------------------------------------

function lastHash(file: string): string {
  if (!fs.existsSync(file)) return "0".repeat(64);
  const rows = readJsonlSync(file);
  if (rows.length === 0) return "0".repeat(64);
  const last = rows[rows.length - 1];
  return typeof last.hash === "string" ? last.hash : "0".repeat(64);
}

export interface AuditAction {
  actor?: string;
  action: string;
  target: string;
  detail?: string;
}

export function audit(cwd: string, entries: AuditAction[]): void {
  const file = auditPath(cwd);
  let chain = lastHash(file);
  const rows = entries.map((e) => {
    const body = { ts: nowIso(), actor: e.actor ?? "cli", action: e.action, target: e.target, detail: e.detail };
    const hash = sha256Hex(chain + JSON.stringify(body));
    const row = { ...body, prevHash: chain, hash };
    chain = hash;
    return row;
  });
  appendJsonlSync(file, rows);
}

export function readAudit(cwd: string, limit = 50): Array<Record<string, string>> {
  const file = auditPath(cwd);
  if (!fs.existsSync(file)) return [];
  const rows = readJsonlSync(file) as Array<Record<string, string>>;
  return rows.slice(-limit);
}

/** Verify the audit chain: hashes linked and hash recomputable. */
export function verifyAudit(cwd: string): { ok: boolean; events: number; problem?: string } {
  const file = auditPath(cwd);
  if (!fs.existsSync(file)) return { ok: true, events: 0 };
  const rows = readJsonlSync(file);
  let prev = "0".repeat(64);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const body = { ts: r.ts, actor: r.actor, action: r.action, target: r.target, detail: r.detail };
    const expect = sha256Hex(prev + JSON.stringify(body));
    if (r.prevHash !== prev) return { ok: false, events: i, problem: `prevHash mismatch at line ${i + 1}` };
    if (r.hash !== expect) return { ok: false, events: i, problem: `hash mismatch at line ${i + 1}` };
    prev = r.hash;
  }
  return { ok: true, events: rows.length };
}
