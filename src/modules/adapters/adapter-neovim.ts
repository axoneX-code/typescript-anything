import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';

/**
 * adapter-neovim — `ta neovim` emits a small Neovim plugin: lua/ta/init.lua
 * (job-based pipeline runner), plugin/ta.lua (user commands), lua/ta/health.lua
 * (:checkhealth ta) and after/ftplugin/typescript.lua (workspace tsserver LSP
 * hint). Files are skipped unless --force.
 */

interface Emit { rel: string; text: string }

async function exists(file: string): Promise<boolean> {
  try { await fsp.access(file); return true; } catch { return false; }
}

function initLua(): string {
  return [
    '-- typescript-anything pipeline runner for Neovim',
    'local M = {}',
    'M.root = vim.fn.getcwd()',
    'function M.run(cmd)',
    '  vim.fn.jobstart({ "npx", "ta", unpack(cmd) }, {',
    '    cwd = M.root,',
    '    on_exit = function(_, code) vim.notify(string.format("ta %s -> exit %d", table.concat(cmd, " "), code)) end,',
    '  })',
    'end',
    'return M',
    '',
  ].join('\n');
}

function pluginLua(): string {
  return [
    '-- user commands for the typescript-anything pipeline',
    'local ta = require("ta")',
    'vim.api.nvim_create_user_command("TATypecheck", function() ta.run({ "gate" }) end, { desc = "run ta gate" })',
    'vim.api.nvim_create_user_command("TAReplay", function() ta.run({ "replay" }) end, { desc = "run ta replay" })',
    'vim.api.nvim_create_user_command("TADiff", function() ta.run({ "diff" }) end, { desc = "run ta diff" })',
    'vim.api.nvim_create_user_command("TAReport", function() ta.run({ "report" }) end, { desc = "run ta report" })',
    '',
  ].join('\n');
}

function healthLua(): string {
  return [
    '-- :checkhealth ta',
    'local M = {}',
    'function M.check()',
    '  vim.health.start("typescript-anything")',
    '  if vim.fn.executable("npx") == 1 then vim.health.ok("npx found on PATH") else vim.health.error("npx not found — pipeline commands cannot run") end',
    '  local root = vim.fn.getcwd()',
    '  if vim.fn.isdirectory(root .. "/.ta") == 1 then vim.health.ok(".ta artifacts dir present (pipeline has run)") else vim.health.info("no .ta dir yet — run any ta command once") end',
    '  if vim.fn.filereadable(root .. "/package.json") == 1 then vim.health.ok("package.json readable from " .. root) else vim.health.error("no package.json — not a project root") end',
    'end',
    'return M',
    '',
  ].join('\n');
}

function ftpluginLua(): string {
  return [
    '-- LSP hint: prefer the workspace TypeScript over the globally installed one',
    'local root = vim.fn.getcwd()',
    'local tsserver = root .. "/node_modules/typescript/lib/tsserverlibrary.js"',
    'if vim.uv.fs_stat(tsserver) then',
    '  vim.lsp.config("tsserver", { cmd = { "typescript-language-server", "--stdio" }, init_options = { hostInfo = "neovim" } })',
    '  vim.lsp.enable("tsserver")',
    'end',
    '',
  ].join('\n');
}

function targets(): Emit[] {
  return [
    { rel: path.join('lua', 'ta', 'init.lua'), text: initLua() },
    { rel: path.join('plugin', 'ta.lua'), text: pluginLua() },
    { rel: path.join('lua', 'ta', 'health.lua'), text: healthLua() },
    { rel: path.join('after', 'ftplugin', 'typescript.lua'), text: ftpluginLua() },
  ];
}

const neovimCommand: CommandSpec = {
  name: 'neovim',
  summary: 'Write a Neovim plugin (lua/ta) with pipeline user commands, a health check, and a tsserver LSP hint.',
  description:
    'Emits lua/ta/init.lua (jobstart-based `npx ta <cmd>` runner), plugin/ta.lua (:TATypecheck/:TAReplay/:TADiff/:TAReport), lua/ta/health.lua (:checkhealth ta verifies npx and .ta/), and after/ftplugin/typescript.lua (starts the workspace typescript-language-server when node_modules TypeScript exists). Existing files are skipped unless --force.',
  usage: 'ta neovim [--force] [--list]',
  run: async (args, ctx: CliContext): Promise<number> => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const files = targets();
    if (args.flags.list === true || args.flags.list === 'true') {
      ctx.log.table(files.map((f) => ({ path: path.join(ctx.config.root, f.rel), bytes: String(f.text.length) })));
      return 0;
    }
    let written = 0;
    for (const f of files) {
      const abs = path.join(ctx.config.root, f.rel);
      if (!force && (await exists(abs))) { ctx.log.info(`neovim: skip ${f.rel} (exists; pass --force)`); continue; }
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, f.text, 'utf8');
      ctx.log.info(`neovim: write ${f.rel}`);
      written++;
    }
    ctx.log.info(`neovim: ${written}/${files.length} lua file(s) emitted (commands + health + lsp hint)`);
    return 0;
  },
};

const m: Module = {
  id: 'adapter-neovim',
  name: 'Neovim Adapter',
  category: 'adapters',
  description: 'Emits a Neovim plugin (ta neovim): a job-based pipeline runner module, user commands, a :checkhealth ta health check, and an ftplugin that prefers the workspace TypeScript server.',
  keywords: ['neovim', 'lua', 'plugin', 'checkhealth', 'tsserver'],
  features: [
    { id: 'adapter-neovim:lua-plugin', name: 'Lua plugin', description: 'lua/ta/init.lua runs any pipeline command via jobstart({ "npx", "ta", ... }) from the editor, notifying exit codes through vim.notify.', kind: 'command' },
    { id: 'adapter-neovim:user-commands', name: 'User commands', description: 'plugin/ta.lua registers :TATypecheck, :TAReplay, :TADiff and :TAReport, each delegating to the runner module.', kind: 'command' },
    { id: 'adapter-neovim:health-check', name: 'Health check', description: 'lua/ta/health.lua powers :checkhealth ta: npx presence is required, and the .ta artifacts dir presence is reported as info.', kind: 'command' },
    { id: 'adapter-neovim:lsp-hints', name: 'LSP hints', description: 'after/ftplugin/typescript.lua enables typescript-language-server only when the workspace node_modules TypeScript exists, hinting the workspace-first policy.', kind: 'command' },
  ],
  register(ctx) {
    try { ctx.registerCommand(neovimCommand); } catch (err) { ctx.log.warn(`adapter-neovim: registration failed: ${String(err)}`); }
  },
};

export default m;
