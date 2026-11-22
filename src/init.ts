/**
 * init.ts — scaffold the .tsa workspace.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { tsaRoot, VERSION, writeJsonAtomic, nowIso } from "./util.js";
import { DEFAULTS } from "./config.js";
import { audit } from "./stateaudit.js";

export function cmdInit(opts: { force?: boolean; json?: boolean }): any {
  const cwd = process.cwd();
  const root = tsaRoot(cwd);
  const dirs = ["ports", "report", "app", "cache"];
  for (const d of dirs) fs.mkdirSync(path.join(root, d), { recursive: true });
  const configFile = path.join(root, "config.json");
  if (!fs.existsSync(configFile) || opts.force) {
    writeJsonAtomic(configFile, { version: 2, note: "edit freely; see `tsa config --keys` for every tunable" });
  }
  const stateFile = path.join(root, "state.json");
  if (!fs.existsSync(stateFile)) {
    writeJsonAtomic(stateFile, { version: 2, createdAt: nowIso(), updatedAt: nowIso(), units: {}, counters: {} });
  }
  const gitignore = path.join(root, ".gitignore");
  fs.writeFileSync(gitignore, ["report/", "cache/", "package/"].join("\n") + "\n");
  audit(cwd, [{ action: "init", target: ".tsa", detail: `typescript-anything v${VERSION} workspace` }]);
  const out = { root, dirs, config: configFile, defaults: Object.keys(DEFAULTS).length };
  if (!opts.json) {
    console.log(`init: ${path.relative(cwd, root)} ready (${dirs.length} dirs, config, state)`);
    console.log(`  ${Object.keys(DEFAULTS).length} tunable keys — tsa config --keys`);
    console.log(`  next: tsa analyze <path> then tsa bridge --id <name> --module <file>`);
  }
  return out;
}
