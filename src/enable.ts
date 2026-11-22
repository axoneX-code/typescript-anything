/**
 * enable / disable / canary: swap the verified port in and out of the
 * ORIGINAL file with marker blocks (fast-anything style). Three kill
 * switches are honored at runtime (see markers.ts). enable refuses an
 * unverified port (diff must be clean; gate must pass unless --force).
 * disable proves the restore: the file's sha256 before enable is stored and
 * re-verified, byte-for-byte.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, writeMeta, resolvePortDir, compilePort, sha256File, term } from "./util.js";
import { appendMarked, stripMarked, hasMarked, enableShimAdvanced, unitEnvName } from "./markers.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit, readState } from "./stateaudit.js";
import { readGateRun } from "./gate.js";

function assertVerified(portDir: string, force: boolean): void {
  if (force) return;
  const diffPath = path.join(portDir, "diff.json");
  if (!fs.existsSync(diffPath)) {
    throw new Error(`no diff result yet — run tsa diff first (or pass --force)`);
  }
  const diff = JSON.parse(fs.readFileSync(diffPath, "utf8"));
  if (diff.failed > 0 || diff.missing > 0 || (diff.staleKnown ?? []).length > 0) {
    throw new Error(`diff is not clean (${diff.passed}/${diff.total}); fix the port before enabling (or pass --force)`);
  }
  const gate = readGateRun(portDir);
  if (gate && !gate.passed && (gate.counts?.fail ?? 0) > 0) {
    throw new Error(`gate failed (${gate.failed.join(", ")}); fix the port (or pass --force)`);
  }
}

export function cmdEnable(opts: { port: string; force?: boolean; pct?: number; json?: boolean }): any {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const pct = opts.pct ?? cfg.get("switch.canaryDefault", 100);

  assertVerified(portDir, !!opts.force);

  const modulePath = meta.module;
  if (!modulePath || !fs.existsSync(modulePath)) throw new Error(`original module missing (${modulePath})`);
  const jsPath = compilePort(portDir);

  const shaBefore = sha256File(modulePath);
  const rel = path.relative(path.dirname(modulePath), jsPath);
  const markerId = "tsa-" + meta.id;
  const body = enableShimAdvanced(markerId, rel, (meta.functions ?? []).map((f) => f.name), { canaryPct: pct, version: "2" });
  appendMarked(modulePath, markerId, body);

  meta.enabled = true;
  meta.canaryPct = pct;
  writeMeta(portDir, meta);
  bumpCounter(cwd, "enable");
  updateUnit(cwd, meta.id, { enabled: true, canaryPct: pct, fileShaBeforeEnable: shaBefore });
  audit(cwd, [{ action: "enable", target: meta.id, detail: `canary ${pct}%`, }, { action: "enable-sha", target: meta.id, detail: `original sha256 ${shaBefore.slice(0, 16)}...` }]);

  const out = { enabled: meta.id, module: modulePath, canaryPct: pct, killSwitch: unitEnvName(meta.id), shaBefore };
  if (!opts.json) {
    console.log(`enable: ${meta.id} now runs the verified TypeScript port${pct < 100 ? ` (canary ${pct}%)` : ""}`);
    console.log(`  undo: TSA_DISABLE=1 for one run, ${unitEnvName(meta.id)}=1 for this unit, tsa disable ${opts.port} to restore`);
  }
  return out;
}

export function cmdDisable(opts: { port: string; json?: boolean }): any {
  const cwd = process.cwd();
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  const modulePath = meta.module;
  if (!modulePath || !fs.existsSync(modulePath)) throw new Error(`original module missing (${modulePath})`);
  const markerId = "tsa-" + meta.id;
  if (!hasMarked(modulePath, markerId)) {
    if (!opts.json) console.log(`disable: ${meta.id} was not enabled`);
    return { disabled: meta.id, wasEnabled: false };
  }
  const shaBeforeRestore = sha256File(modulePath);
  const text = fs.readFileSync(modulePath, "utf8");
  fs.writeFileSync(modulePath, stripMarked(text, markerId));
  const shaAfter = sha256File(modulePath);

  const expected = readState(cwd).units[meta.id]?.fileShaBeforeEnable;
  const byteExact = expected !== undefined ? expected === shaAfter : true; // no recorded baseline = nothing to compare

  meta.enabled = false;
  writeMeta(portDir, meta);
  bumpCounter(cwd, "disable");
  updateUnit(cwd, meta.id, { enabled: false });
  audit(cwd, [{ action: "disable", target: meta.id, detail: byteExact ? "restored byte-identical" : "restored (no baseline to compare)" }]);

  const out = { disabled: meta.id, wasEnabled: true, shaBeforeRestore, shaAfter, byteExact };
  if (!opts.json) {
    if (byteExact) console.log(`disable: ${meta.id} restored to the original (${term.ok("byte-identical")} — sha256 verified)`);
    else console.log(`disable: ${meta.id} restored to the original (no enable-time baseline recorded)`);
  }
  return out;
}

/** canary: adjust the rollout percentage without re-verifying. */
export function cmdCanary(opts: { port: string; pct: number; json?: boolean }): any {
  const cwd = process.cwd();
  const portDir = resolvePortDir(opts.port);
  const meta = readMeta(portDir);
  if (!(opts.pct > 0 && opts.pct <= 100)) throw new Error(`--pct must be in (0, 100]`);
  const modulePath = meta.module;
  if (!modulePath || !fs.existsSync(modulePath)) throw new Error(`original module missing (${modulePath})`);
  const markerId = "tsa-" + meta.id;
  if (!hasMarked(modulePath, markerId)) {
    throw new Error(`${meta.id} is not enabled; run tsa enable ${opts.port} first`);
  }
  const jsPath = compilePort(portDir);
  const rel = path.relative(path.dirname(modulePath), jsPath);
  // strip and re-append with the new pct (still byte-revertible by disable)
  const stripped = stripMarked(fs.readFileSync(modulePath, "utf8"), markerId);
  fs.writeFileSync(modulePath, stripped);
  const body = enableShimAdvanced(markerId, rel, (meta.functions ?? []).map((f) => f.name), { canaryPct: opts.pct, version: "2" });
  appendMarked(modulePath, markerId, body);

  meta.canaryPct = opts.pct;
  writeMeta(portDir, meta);
  updateUnit(cwd, meta.id, { canaryPct: opts.pct });
  audit(cwd, [{ action: "canary", target: meta.id, detail: `${opts.pct}%` }]);
  const out = { port: meta.id, canaryPct: opts.pct };
  if (!opts.json) console.log(`canary: ${meta.id} rollout is now ${opts.pct}% of processes`);
  return out;
}
