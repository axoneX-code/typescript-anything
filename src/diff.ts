/**
 * diff: replay every recorded case against the port and prove behavior.
 *
 *   tsa diff <id> [--float-tolerance 0] [--ignore-key-order] [--actual results.jsonl] [--json]
 *
 * Semantics (mirroring rust-anything harness.rs::diff):
 *  - a case passes when BOTH sides threw, or both returned and the encoded
 *    results are equal as canonical JSON (object key order significant —
 *    JS semantics — unless --ignore-key-order);
 *  - floats only are then forgiven by the relative tolerance;
 *  - known-diffs.jsonl entries {"fn","args","actual","reason"} excuse an
 *    intended difference; the reason is REQUIRED and entries that no longer
 *    occur go stale and are reported;
 *  - mismatches are capped at 20 shown;
 *  - diff-history.jsonl tracks the trend and flags a port "stalled" after 3
 *    attempts that improve nothing.
 * --actual feeds results produced by an EXTERNAL replay driver (e.g. a Rust
 * binary replaying the same cases.jsonl): typescript-anything then verifies
 * any language's port against the recorded behavior.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, resolvePortDir, readJsonlSync, writeJsonSync, writeJsonl, appendJsonlSync, spawnNode, compilePort } from "./util.js";
import { closeEncoded } from "./codec.js";
import { isStale } from "./fingerprint.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit } from "./stateaudit.js";

const SHOWN_MISMATCHES = 20;
const STALL_AFTER = 3;

interface CaseRow { fn: string; args: any[]; ok?: any; error?: string; missing?: boolean }
interface ActualRow { fn: string; args: any[]; actual: { ok?: any; error?: string; missing?: boolean } }

export interface DiffResult {
  total: number;
  passed: number;
  failed: number;
  missing: number;
  mismatches: any[];
  staleKnown: string[];
  stalled: boolean;
  staleRecording: boolean;
  okCases: { [fn: string]: number };
}

export function cmdDiff(opts: { port: string; floatTolerance?: number; ignoreKeyOrder?: boolean; actual?: string; json?: boolean }): DiffResult {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const tol = opts.floatTolerance ?? meta.floatTolerance ?? cfg.get("diff.floatTolerance", 0);
  if (!(tol >= 0 && tol < 1)) throw new Error(`invalid float tolerance ${tol}`);

  const casesPath = path.join(portDir, "cases.jsonl");
  if (!fs.existsSync(casesPath)) throw new Error(`no cases.jsonl in ${portDir}; run tsa record first`);
  const cases: CaseRow[] = readJsonlSync(casesPath);
  if (cases.length === 0) throw new Error(`cases.jsonl is empty; run tsa record first`);

  // freshness (mirror of rust-anything recorded-from staleness)
  const st = isStale(portDir, process.cwd());

  // produce the actual side
  let actuals: ActualRow[];
  if (opts.actual) {
    actuals = readJsonlSync(path.resolve(opts.actual));
  } else {
    const jsPath = compilePort(portDir);
    const outPath = path.join(portDir, "results.jsonl");
    const driver = path.join(__dirname, "drivers", "replay.js");
    const det = cfg.get("record.determinism", true) ? cfg.get("fuzz.seed", 20261122) : 0;
    const r = spawnNode([driver, jsPath, casesPath, outPath, String(det)]);
    if (!r.ok) throw new Error(`replay driver failed:\n${r.stderr}\n${r.stdout}`);
    actuals = readJsonlSync(outPath);
  }
  if (actuals.length !== cases.length) {
    throw new Error(`replay produced ${actuals.length} results for ${cases.length} cases`);
  }

  // known-diffs
  const knownPath = path.join(portDir, "known-diffs.jsonl");
  const known: { fn: string; args: any; actual: any; reason: string }[] = [];
  if (fs.existsSync(knownPath)) {
    for (const k of readJsonlSync(knownPath)) {
      if (!k.fn || k.args === undefined || k.actual === undefined || typeof k.reason !== "string" || !k.reason.trim()) {
        throw new Error(`bad known-diffs line (fn/args/actual required, reason non-empty): ${JSON.stringify(k)}`);
      }
      known.push(k);
    }
  }
  const usedKnown = new Set<number>();

  const mismatches: any[] = [];
  let passed = 0;
  let failed = 0;
  let missing = 0;
  const okCases: { [fn: string]: number } = {};

  for (let i = 0; i < cases.length; i++) {
    const c = cases[i];
    const a = actuals[i];
    const expected = c.ok !== undefined ? { ok: c.ok } : c.error !== undefined ? { error: c.error } : c.missing ? { missing: true } : { bad: true };
    if (c.ok !== undefined) okCases[c.fn] = (okCases[c.fn] ?? 0) + 1;
    const actual = a.actual ?? {};

    let ok: boolean;
    if (actual.missing) {
      ok = false;
      missing++;
    } else if (expected.error !== undefined && actual.error !== undefined) {
      ok = true; // both threw (messages not compared, mirroring rust-anything)
    } else if (expected.error !== undefined || actual.error !== undefined) {
      ok = false;
    } else if (expected.ok !== undefined && actual.ok !== undefined) {
      ok = closeEncoded(expected.ok, actual.ok, tol);
    } else {
      ok = false;
    }

    if (ok) {
      passed++;
      continue;
    }

    // known-diffs lookup: fn + args + actual must match exactly
    let explained = false;
    for (let ki = 0; ki < known.length; ki++) {
      if (ki in usedKnown) continue;
      const k = known[ki];
      if (k.fn !== c.fn) continue;
      if (JSON.stringify(k.args) !== JSON.stringify(c.args)) continue;
      const kActual = JSON.stringify(k.actual);
      const realActual = JSON.stringify(actual.ok !== undefined ? actual.ok : actual.error !== undefined ? { error: actual.error } : { missing: true });
      if (kActual !== realActual) continue;
      explained = true;
      usedKnown.add(ki);
      break;
    }
    if (explained) {
      passed++;
      continue;
    }

    failed++;
    if (mismatches.length < SHOWN_MISMATCHES) {
      mismatches.push({ fn: c.fn, args: c.args, expected, actual });
    }
  }

  const staleKnown = known.filter((_k, ki) => !(ki in usedKnown)).map((k) => `${k.fn} ${JSON.stringify(k.args).slice(0, 60)}`);

  // trend / stall detection (mirrors rust-anything recording.rs STALL_AFTER)
  const historyPath = path.join(portDir, "diff-history.jsonl");
  const history: { passed: number; total: number; ts: string }[] = fs.existsSync(historyPath)
    ? readJsonlSync(historyPath).filter((h: any) => h.total === cases.length)
    : [];
  appendJsonlSync(path.join(portDir, "diff-history.jsonl"), [{ passed, total: cases.length, ts: new Date().toISOString() }]);
  const recent = history.slice(-STALL_AFTER).map((h) => h.passed);
  const stalled =
    history.length >= STALL_AFTER &&
    recent.length === STALL_AFTER &&
    history[history.length - 1].passed < cases.length && // only while still failing
    Math.max(...recent) <= Math.max(...history.slice(0, -STALL_AFTER).map((h) => h.passed));

  const result: DiffResult = {
    total: cases.length,
    passed,
    failed,
    missing,
    mismatches,
    staleKnown,
    stalled,
    staleRecording: st.stale,
    okCases,
  };
  writeJsonSync(path.join(portDir, "diff.json"), result);

  bumpCounter(cwd, "diff");
  updateUnit(cwd, meta.id, {
    lastDiff: { passed, total: cases.length, at: new Date().toISOString() },
    failStreak: failed === 0 ? 0 : (readStateFailStreak(cwd, meta.id) + 1),
  });
  audit(cwd, [{ action: "diff", target: meta.id, detail: `${passed}/${cases.length} matched` }]);

  if (!opts.json) {
    const status = failed === 0 && missing === 0 && staleKnown.length === 0 ? "PASS" : "FAIL";
    console.log(`diff ${meta.id}: ${status}  ${passed}/${cases.length} cases matched${missing ? `, ${missing} missing` : ""}${failed ? `, ${failed} failed` : ""}`);
    for (const m of mismatches) {
      console.log(`  ✗ ${m.fn}(${m.args.map((a: any) => JSON.stringify(a)).join(", ").slice(0, 100)})`);
      console.log(`      expected: ${JSON.stringify(m.expected).slice(0, 160)}`);
      console.log(`      actual:   ${JSON.stringify(m.actual).slice(0, 160)}`);
    }
    if (staleKnown.length) console.log(`  ⚠ stale known-diffs (no longer occur, remove them): ${staleKnown.join("; ")}`);
    if (stalled) console.log(`  ⚠ stalled: ${STALL_AFTER} attempts with no improvement — reconsider the approach`);
    if (st.stale) console.log(`  ⚠ original changed since recording (fingerprint mismatch) — re-run tsa record`);
  }
  return result;
}

function readStateFailStreak(cwd: string, id: string): number {
  try {
    const { readState } = require("./stateaudit") as typeof import("./stateaudit.js");
    return readState(cwd).units[id]?.failStreak ?? 0;
  } catch {
    return 0;
  }
}
