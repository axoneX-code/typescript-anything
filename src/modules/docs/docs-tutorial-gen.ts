import { spawnSync } from 'node:child_process';
import { promises as fsp, accessSync } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-tutorial-gen — `ta tutorial [file]` parses "## Step N:" sections from
 * a tutorial markdown file, runs each step's bash block under an executable
 * allowlist (denylisted tokens are skipped, never run), evaluates `- expect:`
 * checkpoints (file existence, output substrings), and writes a progress
 * checklist to .ta/docs-tutorial.md.
 */

interface Step {
  n: number;
  title: string;
  command: string;
  expects: Array<{ kind: 'file' | 'output'; value: string }>;
}

interface StepResult {
  step: Step;
  status: 'pass' | 'fail' | 'skip';
  exit: string;
  durationMs: number;
  stdout: string;
  note: string;
  checkpoint: string[];
}

const ALLOWED = new Set(['ta', 'node', 'npm', 'npx', 'ls', 'cat', 'echo', 'pwd', 'mkdir', 'git']);
const DENY_TOKENS = ['rm', 'sudo', 'curl', 'wget', 'dd', 'mkfs', 'chmod', 'chown', 'mv', 'kill', 'shutdown', '&&', '|', '>', '<', ';', '`', 'publish'];
const GIT_SUB = new Set(['status', 'log', 'diff', 'show']);

function parseSteps(text: string): Step[] {
  const lines = text.split('\n');
  const steps: Step[] = [];
  let current: Step | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const h = /^##\s+[Ss]tep\s+(\d+)[:.]?\s*(.*)$/.exec(line);
    if (h) {
      current = { n: Number(h[1]), title: h[2]?.trim() || `step ${h[1]}`, command: '', expects: [] };
      steps.push(current);
      continue;
    }
    if (current === null) continue;
    if (line.trim().startsWith('- expect:')) {
      const body = line.trim().slice(9).trim();
      const file = /^file\s+(.+)$/.exec(body);
      const output = /^output\s+(.+)$/.exec(body);
      if (file) current.expects.push({ kind: 'file', value: file[1]?.trim() ?? '' });
      else if (output) current.expects.push({ kind: 'output', value: (output[1] ?? '').replace(/^["']|["']$/g, '').trim() });
      continue;
    }
    if (line.startsWith('```bash') || line.startsWith('```sh')) {
      const body: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        if ((lines[j] ?? '').startsWith('```')) { i = j; break; }
        body.push(lines[j] ?? '');
      }
      if (current.command === '') current.command = body.join('\n').trim();
    }
  }
  return steps.filter((s) => s.command !== '' || s.expects.length > 0);
}

function runStep(step: Step, root: string): StepResult {
  const base: StepResult = { step, status: 'skip', exit: '—', durationMs: 0, stdout: '', note: '', checkpoint: [] };
  const tokens = step.command.split(/\s+/).filter((t) => t !== '');
  const prog = (tokens[0] ?? '').split('/').pop() ?? '';
  if (tokens.length === 0) return { ...base, note: 'empty command' };
  if (tokens.some((t) => DENY_TOKENS.some((d) => t === d || t.startsWith(d)))) {
    return { ...base, note: `command denied by allowlist: ${step.command.slice(0, 60)}` };
  }
  if (!ALLOWED.has(prog)) return { ...base, note: `executable '${prog}' is not allowlisted (ta, node, npm, npx, ls, cat, echo, pwd, mkdir, git)` };
  if (prog === 'git' && !GIT_SUB.has(tokens[1] ?? '')) return { ...base, note: `git subcommand '${tokens[1] ?? ''}' not allowlisted (status, log, diff, show)` };
  const started = Date.now();
  const r = spawnSync(prog, tokens.slice(1), { cwd: root, encoding: 'utf8', timeout: 60000 });
  const durationMs = Date.now() - started;
  const exit = r.status === null ? 'timeout' : String(r.status);
  const stdout = `${r.stdout ?? ''}`.trim();
  const ok = r.status === 0;
  const checkpoint: string[] = [];
  let checksOk = true;
  for (const e of step.expects) {
    if (e.kind === 'file') {
      let exists = false;
      try { accessSync(path.join(root, e.value)); exists = true; } catch { exists = false; }
      checkpoint.push(`${exists ? '✓' : '✗'} file exists: ${e.value}`);
      if (!exists) checksOk = false;
    } else {
      const hit = (stdout + (r.stderr ?? '')).includes(e.value);
      checkpoint.push(`${hit ? '✓' : '✗'} output contains: ${e.value}`);
      if (!hit) checksOk = false;
    }
  }
  const status: StepResult['status'] = ok && checksOk ? 'pass' : 'fail';
  return { ...base, status, exit, durationMs, stdout: stdout.slice(0, 500), note: ok ? 'command succeeded' : `command exit ${exit}`, checkpoint };
}

async function findTutorial(root: string, explicit: string): Promise<string | null> {
  const candidates = explicit !== ''
    ? [path.resolve(root, explicit)]
    : [path.join(root, 'docs', 'TUTORIAL.md'), path.join(root, 'docs', 'tutorial.md'), path.join(root, 'TUTORIAL.md')];
  for (const c of candidates) {
    try {
      const st = await fsp.stat(c);
      if (st.isFile()) return c;
    } catch { /* try next candidate */ }
  }
  return null;
}

const tutorialCommand: CommandSpec = {
  name: 'tutorial',
  summary: 'Run the step-by-step tutorial markdown under an allowlist and write a verified progress report to .ta/docs-tutorial.md.',
  description:
    'Parses "## Step N:" headings (with their bash fences and "- expect: file <path>" / "- expect: output <text>" checkpoint lines), executes each command with spawnSync (60s timeout) against an executable allowlist — denylisted tokens like rm/sudo/redirects are skipped and reported, never run — then evaluates checkpoints and renders a progress checklist with per-step exit codes and output excerpts.',
  usage: 'ta tutorial [docs/TUTORIAL.md]',
  run: async (args, ctx: CliContext): Promise<number> => {
    try {
      const explicit = typeof args.positionals[0] === 'string' ? args.positionals[0] ?? '' : '';
      const file = await findTutorial(ctx.config.root, explicit);
      if (file === null) {
        ctx.log.error(`tutorial: no tutorial markdown found (looked for ${explicit || 'docs/TUTORIAL.md'} and defaults)`);
        return 2;
      }
      const steps = parseSteps(await fsp.readFile(file, 'utf8'));
      if (steps.length === 0) {
        ctx.log.warn(`tutorial: no "## Step N:" sections with commands in ${file} — report rendered empty`);
      }
      const results = steps.map((s) => runStep(s, ctx.config.root));
      const passed = results.filter((r) => r.status === 'pass').length;
      const pct = steps.length > 0 ? Math.round((passed / steps.length) * 100) : 0;
      const out: string[] = [];
      out.push(`# Tutorial run — ${path.relative(ctx.config.root, file)} — ${new Date().toISOString()}`, '');
      out.push(`## Progress: ${passed}/${steps.length} steps verified (${pct}%)`, '');
      out.push('| step | title | status | exit | ms |', '| --- | --- | --- | --- | --- |');
      for (const r of results) out.push(`| ${r.step.n} | ${r.step.title.replace(/\|/g, '/')} | ${r.status} | ${r.exit} | ${r.durationMs} |`);
      out.push('');
      for (const r of results) {
        out.push(`## Step ${r.step.n}: ${r.step.title}`, '');
        out.push('```bash', r.step.command, '```', '');
        out.push(`- status: **${r.status}** — ${r.note} (exit ${r.exit}, ${r.durationMs} ms)`);
        for (const c of r.checkpoint) out.push(`- checkpoint: ${c}`);
        if (r.stdout) out.push('', '```text', r.stdout, '```', '');
      }
      const outPath = path.join(ctx.config.artifactsDir, 'docs-tutorial.md');
      await fsp.mkdir(path.dirname(outPath), { recursive: true });
      await fsp.writeFile(outPath, out.join('\n') + '\n', 'utf8');
      ctx.log.info(`tutorial: ${passed}/${steps.length} steps verified (${pct}%) -> ${outPath}`);
      return results.some((r) => r.status === 'fail') ? 1 : 0;
    } catch (err) {
      ctx.log.error(`tutorial: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-tutorial-gen',
  name: 'Tutorial Gen',
  category: 'docs',
  description: 'Verifies step-by-step tutorials by really running them: parses Step N sections with bash fences, executes each command under an allowlist with timeouts, evaluates file/output checkpoints, and renders a progress checklist.',
  keywords: ['tutorial', 'steps', 'verification', 'docs', 'allowlist'],
  features: [
    { id: 'docs-tutorial-gen:steps', name: 'Step parsing', description: 'Parses "## Step N: title" headings with their first bash/sh fence plus "- expect:" checkpoint list items from the tutorial markdown (explicit path or docs/TUTORIAL.md default).', kind: 'command' },
    { id: 'docs-tutorial-gen:verify', name: 'Verify execution', description: 'Each step command runs via spawnSync with a 60s timeout; executable allowlist (ta, node, npm, npx, ls, cat, echo, pwd, mkdir, git status/log/diff/show) with denylisted tokens (rm, sudo, redirects, pipes) skipped and reported instead of run.', kind: 'policy' },
    { id: 'docs-tutorial-gen:checkpoints', name: 'Checkpoints', description: 'Per-step expectations — file existence (fs access) and output substrings (stdout+stderr) — are evaluated after the command and rendered as ✓/✗ lines.', kind: 'check' },
    { id: 'docs-tutorial-gen:progress', name: 'Progress checklist', description: 'A "Progress: N/M steps verified (P%)" header plus a status table and per-step sections with exit codes, durations, checkpoints, and output excerpts land in .ta/docs-tutorial.md.', kind: 'report' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(tutorialCommand);
    } catch {
      ctx.log.warn('docs-tutorial-gen: command registration failed — skipping');
    }
  },
};

export default m;
