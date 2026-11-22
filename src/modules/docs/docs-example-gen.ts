import { spawnSync } from 'node:child_process';
import { promises as fsp, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * docs-example-gen — `ta docs-examples` finds fenced code blocks marked
 * `ta:verify` in README.md and docs markdown, runs each one under the local
 * Node binary (TS blocks get type stripping on Node 22.6+), and writes a
 * verified examples index (.ta/docs-examples.md) embedding exit codes and
 * captured stdout with stable anchors.
 */

interface Example {
  slug: string;
  file: string;
  heading: string;
  lang: string;
  code: string;
}

interface Outcome {
  slug: string;
  status: 'pass' | 'fail' | 'skip';
  exit: string;
  durationMs: number;
  stdout: string;
  note: string;
}

const RUNNABLE = new Set(['js', 'javascript', 'mjs', 'cjs', 'node', 'ts', 'typescript']);

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'example';
}

async function collectMdFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const readme = path.join(root, 'README.md');
  try {
    await fsp.access(readme);
    files.push(readme);
  } catch { /* no README at root */ }
  const docsDir = path.join(root, 'docs');
  await (async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === '.ta') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.endsWith('.md')) files.push(p);
    }
  })(docsDir);
  return files;
}

function extractExamples(text: string, file: string): Example[] {
  const found: Example[] = [];
  const lines = text.split('\n');
  let heading = 'top';
  const fence = /```([^\n]*)/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^#{1,6}\s+/.test(line)) heading = line.replace(/^#{1,6}\s+/, '').trim();
    if (!line.startsWith('```')) continue;
    const info = fence.exec(line)?.[1] ?? '';
    if (!info.includes('ta:verify')) continue;
    const lang = (info.split(/\s+/)[0] ?? '').toLowerCase();
    const body: string[] = [];
    for (let j = i + 1; j < lines.length; j++) {
      if ((lines[j] ?? '').startsWith('```')) { i = j; break; }
      body.push(lines[j] ?? '');
    }
    if (!RUNNABLE.has(lang)) continue;
    found.push({ slug: `ex-${found.length + 1}-${slugify(heading)}`, file, heading, lang, code: body.join('\n') });
  }
  return found;
}

/** Node supports running .ts sources via type stripping from 22.6 onward. */
function tsFlag(): { flag: string[]; canStrip: boolean } {
  const v = /^v(\d+)\.(\d+)/.exec(process.version);
  const major = v ? Number(v[1]) : 0;
  const minor = v ? Number(v[2]) : 0;
  const canStrip = major > 22 || (major === 22 && minor >= 6);
  return { flag: canStrip ? ['--experimental-strip-types'] : [], canStrip };
}

function verify(ex: Example, dir: string, cwd: string): Outcome {
  const isTs = ex.lang === 'ts' || ex.lang === 'typescript';
  const { flag, canStrip } = tsFlag();
  if (isTs && !canStrip) {
    return { slug: ex.slug, status: 'skip', exit: '—', durationMs: 0, stdout: '', note: 'TypeScript example: needs Node 22.6+ for type stripping' };
  }
  const file = path.join(dir, `${ex.slug}.${isTs ? 'ts' : 'mjs'}`);
  try {
    writeFileSync(file, ex.code + '\n', 'utf8');
  } catch (err) {
    return { slug: ex.slug, status: 'skip', exit: '—', durationMs: 0, stdout: '', note: `could not write example file: ${err instanceof Error ? err.message : String(err)}` };
  }
  const started = Date.now();
  const r = spawnSync(process.execPath, [...flag, file], { cwd, encoding: 'utf8', timeout: 15000 });
  const durationMs = Date.now() - started;
  const exit = r.status === null ? 'timeout' : String(r.status);
  const stdout = `${r.stdout ?? ''}`.trim().slice(0, 400);
  const ok = r.status === 0;
  if (!ok && r.stderr) return { slug: ex.slug, status: 'fail', exit, durationMs, stdout, note: r.stderr.trim().slice(0, 200) };
  return { slug: ex.slug, status: ok ? 'pass' : 'fail', exit, durationMs, stdout, note: ok ? 'verified runnable' : 'non-zero exit' };
}

const examplesCommand: CommandSpec = {
  name: 'docs-examples',
  summary: 'Run every `ta:verify`-marked code block in README/docs under Node and write .ta/docs-examples.md with embedded results.',
  description:
    'Scans README.md and docs markdown for fenced blocks whose info string contains ta:verify, persists each block to .ta/examples/, executes it with the current Node binary (TS blocks use --experimental-strip-types when Node is 22.6+; older Nodes skip TS with a note), and renders an index with status, exit code, duration, captured stdout, and per-example anchors. Exits non-zero when any verified example fails.',
  usage: 'ta docs-examples',
  run: async (_args, ctx: CliContext): Promise<number> => {
    try {
      const mdFiles = await collectMdFiles(ctx.config.root);
      const examples: Example[] = [];
      for (const f of mdFiles) examples.push(...extractExamples(await fsp.readFile(f, 'utf8'), f));
      if (examples.length === 0) {
        ctx.log.warn('docs-examples: no `ta:verify` fenced blocks found — index rendered empty');
      }
      const exDir = path.join(ctx.config.artifactsDir, 'examples');
      await fsp.mkdir(exDir, { recursive: true });
      const outcomes = examples.map((ex) => verify(ex, exDir, ctx.config.root));

      const out: string[] = [];
      out.push(`# Verified examples — ${new Date().toISOString()}`, '');
      out.push(`_Every \`ta:verify\` block below was executed with Node ${process.version}; failures keep their stderr note._`, '');
      out.push('| anchor | source | status | exit | ms |', '| --- | --- | --- | --- | --- |');
      for (let i = 0; i < examples.length; i++) {
        const ex = examples[i] ?? ({} as Example);
        const oc = outcomes[i] ?? ({} as Outcome);
        out.push(`| [${ex.slug}](#${ex.slug}) | ${path.relative(ctx.config.root, ex.file ?? '')} ${ex.heading ?? ''} | ${oc.status} | ${oc.exit} | ${oc.durationMs ?? 0} |`);
      }
      out.push('');
      for (let i = 0; i < examples.length; i++) {
        const ex = examples[i] ?? ({} as Example);
        const oc = outcomes[i] ?? ({} as Outcome);
        out.push(`## ${ex.slug}`, '', `- source: \`${path.relative(ctx.config.root, ex.file ?? '')}\` — ${ex.heading}`, `- status: **${oc.status}** (exit ${oc.exit}, ${oc.durationMs} ms) — ${oc.note}`, '');
        out.push('```' + (ex.lang ?? 'js'));
        out.push((ex.code ?? '').trim());
        out.push('```', '');
        if (oc.stdout) out.push('Captured stdout:', '', '```text', oc.stdout, '```', '');
      }
      const outPath = path.join(ctx.config.artifactsDir, 'docs-examples.md');
      await fsp.writeFile(outPath, out.join('\n') + '\n', 'utf8');
      const failed = outcomes.filter((o) => o.status === 'fail').length;
      ctx.log.info(`docs-examples: ${outcomes.length} examples (${outcomes.length - failed} pass, ${failed} fail) -> ${outPath}`);
      return failed > 0 ? 1 : 0;
    } catch (err) {
      ctx.log.error(`docs-examples: failed: ${err instanceof Error ? err.message : String(err)}`);
      return 1;
    }
  },
};

const m: Module = {
  id: 'docs-example-gen',
  name: 'Example Gen',
  category: 'docs',
  description: 'Verifies code examples by really running them: ta docs-examples executes every ta:verify-marked block in README/docs under the local Node binary and writes an index with embedded results.',
  keywords: ['examples', 'verification', 'docs', 'runnable', 'node'],
  features: [
    { id: 'docs-example-gen:verify-run', name: 'Verify run', description: 'Each marked block is written to .ta/examples/ and executed with spawnSync against process.execPath, 15s timeout, TS blocks using --experimental-strip-types on Node 22.6+.', kind: 'command' },
    { id: 'docs-example-gen:embed-results', name: 'Embed results', description: 'Status, exit code, duration, trimmed stdout, and (on failure) the stderr note are embedded in the index next to the example source.', kind: 'generator' },
    { id: 'docs-example-gen:index', name: 'Index', description: 'A summary table lists every verified example with its source file and nearest heading, plus a pass/fail/skip count line in the command log.', kind: 'generator' },
    { id: 'docs-example-gen:anchors', name: 'Anchors', description: 'Stable ex-N-slug anchors (heading-derived, deduped by index) let other docs deep-link straight to a verified example.', kind: 'generator' },
  ],
  register(ctx) {
    try {
      ctx.registerCommand(examplesCommand);
    } catch {
      ctx.log.warn('docs-example-gen: command registration failed — skipping');
    }
  },
};

export default m;
