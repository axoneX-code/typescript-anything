/**
 * doctor.ts — environment check runner over the 25-check registry.
 *
 *   tsa doctor [--only id] [--json]
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { DOCTOR_CHECKS } from "./doctorchecks.js";
import { tsaRoot, portsRoot, listPortIds, term, readJsonSync, execOut } from "./util.js";
import { loadConfigLegacy } from "./config.js";
import type { DoctorCtx } from "./contracts.js";
import { verifyAudit } from "./stateaudit.js";

export async function cmdDoctor(opts: { only?: string[]; json?: boolean }): Promise<any> {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd);
  const readText = (rel: string): string | undefined => {
    try {
      const abs = path.isAbsolute(rel) ? rel : path.join(cwd, rel);
      if (!fs.existsSync(abs)) return undefined;
      return fs.readFileSync(abs, "utf8") as string;
    } catch {
      return undefined;
    }
  };
  const ctx: DoctorCtx = {
    cwd,
    accessor: cfg.accessor,
    readText,
    exec: (cmd: string, args: string[], o?: { timeoutMs?: number }) => execOut(cmd, args, { cwd, timeoutMs: o?.timeoutMs ?? 60_000 }),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    portsRoot: portsRoot(cwd),
    hasPortsRoot: fs.existsSync(portsRoot(cwd)),
    stateExists: fs.existsSync(path.join(tsaRoot(cwd), "state.json")),
    configExists: !!cfg.file,
    portIds: listPortIds(cwd),
  };

  const selected = opts.only ? DOCTOR_CHECKS.filter((c) => opts.only!.includes(c.id)) : DOCTOR_CHECKS;
  const results: { id: string; name: string; category: string; status: string; message: string; fix?: string }[] = [];
  for (const check of selected) {
    let res;
    try {
      const out = check.run(ctx);
      res = out && typeof (out as Promise<unknown>).then === "function" ? await out : (out as { status: string; message: string; fix?: string });
    } catch (e: any) {
      res = { status: "fail", message: `threw: ${String(e?.message ?? e).slice(0, 200)}` };
    }
    if (!res) res = { status: "skip", message: "no result" };
    results.push({ id: check.id, name: check.name, category: check.category, status: res.status, message: res.message, fix: res.fix });
  }

  // chain check rides along for free when running the full registry
  const chain = verifyAudit(cwd);
  const counts = { pass: 0, warn: 0, fail: 0, skip: 0 };
  for (const r of results) counts[r.status as keyof typeof counts]++;
  const out = { counts, results, auditChain: chain };

  if (!opts.json) {
    console.log(`doctor: ${counts.pass} pass, ${counts.warn} warn, ${counts.fail} fail, ${counts.skip} skip`);
    for (const r of results) {
      const mark = r.status === "pass" ? term.ok("ok  ") : r.status === "warn" ? term.warn("warn") : r.status === "fail" ? term.err("FAIL") : term.dim("skip");
      console.log(`  ${mark} ${r.id.padEnd(22)} ${r.message}`);
      if (r.status === "fail" && r.fix) console.log(`        fix: ${r.fix}`);
    }
    if (!chain.ok && fs.existsSync(path.join(tsaRoot(cwd), "audit.jsonl"))) console.log(`  ${term.err("FAIL")} audit-chain          ${chain.problem}`);
    if (counts.fail > 0) process.exitCode = 1;
  }
  return out;
}
