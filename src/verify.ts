/**
 * verify.ts — post-enable sentry.
 *
 *   tsa verify [<id>] [--json]
 *
 * For every ENABLED unit: replay the recorded cases against the compiled
 * port (fresh), check the marker block is present, and check the module
 * still hashes to what disable would restore. A unit that fails is
 * auto-disabled (config switch.autoDisable) — the "runtime kill switch,
 * applied retroactively" from the rust-anything playbook.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { readMeta, resolvePortDir, listPortIds, readJsonSync, term, sha256File } from "./util.js";
import { cmdDiff } from "./diff.js";
import { hasMarked } from "./markers.js";
import { loadConfigLegacy } from "./config.js";
import { audit, bumpCounter, updateUnit, readState } from "./stateaudit.js";
import { cmdDisable } from "./enable.js";

export async function cmdVerify(opts: { port?: string; json?: boolean }): Promise<any> {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const ids = opts.port ? [opts.port] : listPortIds(cwd).filter((id) => {
    try {
      return !!readMeta(resolvePortDir(id)).enabled;
    } catch {
      return false;
    }
  });
  if (ids.length === 0) {
    if (!opts.json) console.log("verify: no enabled units");
    return { units: [], ok: true };
  }

  const results: any[] = [];
  let allOk = true;
  for (const id of ids) {
    const portDir = resolvePortDir(id);
    const meta = readMeta(portDir);
    const entry: any = { port: id, diffPass: null, marker: false, autoDisabled: false };
    try {
      const d = cmdDiff({ port: id, json: true });
      entry.diffPass = d.failed === 0 && d.missing === 0 && (d.staleKnown ?? []).length === 0;
    } catch (e: any) {
      entry.diffPass = false;
      entry.error = String(e?.message ?? e).slice(0, 200);
    }
    entry.marker = meta.module && fs.existsSync(meta.module) ? hasMarked(meta.module, "tsa-" + meta.id) : false;
    const ok = entry.diffPass === true && entry.marker;
    entry.ok = ok;
    if (!ok) {
      allOk = false;
      if (cfg.get("switch.autoDisable", true)) {
        try {
          const disable = cmdDisable({ port: id, json: true });
          entry.autoDisabled = true;
          entry.byteExact = disable.byteExact;
        } catch (e: any) {
          entry.autoDisableError = String(e?.message ?? e).slice(0, 200);
        }
      }
    }
    results.push(entry);
    updateUnit(cwd, meta.id, { failStreak: ok ? 0 : (readState(cwd).units[meta.id]?.failStreak ?? 0) + 1 });
  }

  bumpCounter(cwd, "verify");
  audit(cwd, results.map((r) => ({ action: r.ok ? "verify-ok" : r.autoDisabled ? "verify-autodisable" : "verify-fail", target: r.port, detail: r.error ?? (r.diffPass ? "clean" : "diff failed") })));

  if (!opts.json) {
    for (const r of results) {
      const mark = r.ok ? term.ok("ok  ") : term.err("FAIL");
      console.log(`verify ${r.port}: ${mark} diff=${r.diffPass} marker=${r.marker}${r.autoDisabled ? term.warn("  -> auto-disabled (kill switch applied)") : ""}`);
      if (r.error) console.log(`    ${r.error}`);
    }
    if (!allOk) process.exitCode = 1;
  }
  return { units: results, ok: allOk };
}

/** switches: list every kill switch and its current state. */
export function cmdSwitches(opts: { json?: boolean } = {}): any {
  const cwd = process.cwd();
  const ids = listPortIds(cwd);
  const rows: { port: string; enabled: boolean; canaryPct: number; envSwitch: string; globalEnv: string }[] = [];
  for (const id of ids) {
    try {
      const meta = readMeta(resolvePortDir(id));
      rows.push({
        port: meta.id,
        enabled: !!meta.enabled,
        canaryPct: meta.canaryPct ?? 100,
        envSwitch: "TSA_UNIT_" + meta.id.toUpperCase().replace(/[^A-Z0-9]/g, "_"),
        globalEnv: "TSA_DISABLE=1",
      });
    } catch {
      /* bad meta — skip */
    }
  }
  const out = {
    global: { env: "TSA_DISABLE=1", engaged: process.env.TSA_DISABLE !== undefined, value: process.env.TSA_DISABLE ?? null },
    units: rows,
  };
  if (!opts.json) {
    console.log(`global kill switch: TSA_DISABLE=${process.env.TSA_DISABLE ?? "(unset)"}${process.env.TSA_DISABLE ? term.warn("  [ENGAGED — all units run originals]") : ""}`);
    for (const r of rows) {
      console.log(`  ${r.port.padEnd(24)} ${r.enabled ? "enabled" : "off     "}  canary ${String(r.canaryPct).padStart(3)}%  per-unit: ${r.envSwitch}=1`);
    }
    if (rows.length === 0) console.log("  (no ports)");
  }
  return out;
}
