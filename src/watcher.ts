/**
 * watcher.ts — re-run a pipeline command when project files change.
 *
 *   tsa watch <id> [--command diff|go|gate] [--debounce 400]
 *
 * fs.watch on the cwd tree (skipping node_modules/.tsa/.git/dist) with
 * debounce; Ctrl-C to stop.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { term } from "./util.js";
import { loadConfigLegacy } from "./config.js";

export function cmdWatch(opts: { port?: string; command?: string; debounce?: number; json?: boolean }): Promise<never> {
  const cwd = process.cwd();
  const cfg = loadConfigLegacy(cwd).accessor;
  const port = opts.port;
  const command = opts.command ?? cfg.get("watch.command", "diff");
  const debounceMs = opts.debounce ?? cfg.get("watch.debounceMs", 400);
  const ignore = cfg.get("watch.ignore", ["node_modules", ".git", ".tsa/cache"] as string[]);
  if (!port) throw new Error("watch needs a port id (its original module is watched)");
  const target = path.join(cwd, "src");

  const { spawn } = require("node:child_process") as typeof import("node:child_process");
  let timer: NodeJS.Timeout | undefined;
  let running = false;

  const run = (): void => {
    if (running) return;
    running = true;
    console.log(term.dim(`> tsa ${command} ${port}`));
    const child = spawn(process.execPath, [path.join(__dirname, "main.js"), command, port, "--json"], { cwd, stdio: "inherit" });
    child.on("exit", () => {
      running = false;
    });
  };

  const dirs: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 4) return;
    if (!fs.existsSync(dir)) return;
    dirs.push(dir);
    try {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && !ignore.includes(e.name) && e.name !== "dist") walk(path.join(dir, e.name), depth + 1);
      }
    } catch {
      /* unreadable — skip */
    }
  };
  walk(target, 0);
  walk(path.dirname(target), 1);

  console.log(`watch: ${dirs.length} directories; will run 'tsa ${command} ${port}' ~${debounceMs}ms after changes. Ctrl-C to stop.`);
  run();
  for (const dir of dirs) {
    try {
      fs.watch(dir, { persistent: true }, (_event, file) => {
        if (file && /\.(ts|js|mjs|cjs)$/.test(file) === false) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(run, debounceMs);
      });
    } catch {
      /* skip */
    }
  }
  return new Promise(() => undefined) as Promise<never>;
}
