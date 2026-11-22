#!/usr/bin/env node
/**
 * End-to-end demo of the proof pipeline:
 * record -> port -> replay -> diff -> gate -> revert (kill switch).
 * Runs against the example projects in examples/.
 */
import { promises as fsp } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const cli = path.join(root, 'dist', 'cli.js');
const work = await fsp.mkdtemp('/tmp/ta-demo-');

const run = (label, args, opts = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, [cli, ...args], { cwd: opts.cwd ?? work, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => {
    console.log(`\n=== ${label} -> exit ${code} ===`);
    console.log(out.trim().split('\n').slice(-6).join('\n'));
    resolve(code);
  });
});

console.log(`demo workspace: ${work}`);
await fsp.copyFile(path.join(here, 'slugify', 'index.js'), path.join(work, 'index.js'));

const hasTs = async (p) => fsp.stat(path.join(p, 'index.ts')).then(() => true, () => false);

await run('ta record (capture evidence)', ['record', '--entry', 'index.js', '--cases', '40']);
await run('ta port (generate typed port with reversible markers)', ['port', '--entry', '.']);
console.log(`ported file exists: ${await hasTs(work)}`);
await run('ta replay (re-run every case against the port)', ['replay', '--entry', 'index.ts']);
await run('ta diff (the proof step)', ['diff']);
await run('ta report (aggregate artifacts)', ['report']);
await run('ta revert (kill switch: byte-exact undo)', ['revert']);
console.log(`ported file removed by kill switch: ${!(await hasTs(work))}`);
console.log('\noriginal source untouched:', (await fsp.readFile(path.join(work, 'index.js'), 'utf8')).includes('deaccentSlow'));
await fsp.rm(work, { recursive: true, force: true });
console.log('\ndemo complete.');
