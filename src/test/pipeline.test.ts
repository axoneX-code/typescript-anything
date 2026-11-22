import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadConfig } from '../config.js';
import { buildApp } from '../registry.js';
import { createLogger } from '../logger.js';
import { CORE_COMMAND_MAP } from '../commands/index.js';
import type { ParsedArgs, CliContext } from '../types.js';

const demo = `
const ACCENTS = { é: 'e', ü: 'u', ß: 'ss' };
export function normalize(s) {
  if (typeof s !== 'string') throw new Error('normalize: string required');
  let out = '';
  for (const ch of s) out = out + (ACCENTS[ch] || ch);
  return out.toLowerCase();
}
export function count(s) { return normalize(s).length; }
`;

async function runCommand(name: string, flags: Record<string, string | boolean>, positionals: string[] = []): Promise<number> {
  const dir = ctxDir;
  const config = await loadConfig(dir);
  const log = createLogger('silent');
  const app = buildApp(config, log);
  const ctx: CliContext = { config, log, app };
  const cmd = CORE_COMMAND_MAP.get(name)!;
  const args: ParsedArgs = { positionals, flags, raw: [] };
  return cmd.run(args, ctx);
}

let ctxDir: string;

test('pipeline: record -> port -> replay -> diff proves parity', async () => {
  ctxDir = mkdtempSync(path.join(tmpdir(), 'ta-e2e-'));
  try {
    writeFileSync(path.join(ctxDir, 'lib.js'), demo, 'utf8');

    const recordExit = await runCommand('record', { entry: 'lib.js', cases: '24' });
    assert.equal(recordExit, 0);
    assert.ok(existsSync(path.join(ctxDir, '.ta', 'cases.jsonl')));
    const cases = readFileSync(path.join(ctxDir, '.ta', 'cases.jsonl'), 'utf8').split('\n').filter(Boolean);
    assert.ok(cases.length >= 20, `expected >=20 cases, got ${cases.length}`);

    const portExit = await runCommand('port', { entry: '.' });
    assert.equal(portExit, 0);
    const portedPath = path.join(ctxDir, 'lib.ts');
    assert.ok(existsSync(portedPath), 'ported lib.ts not written');
    const ported = readFileSync(portedPath, 'utf8');
    assert.ok(ported.includes('>>> typescript-anything: port:header >>>'), 'header marker missing');
    assert.ok(ported.includes('>>> typescript-anything: port:types >>>'), 'types marker missing');

    const replayExit = await runCommand('replay', { entry: 'lib.ts' });
    assert.equal(replayExit, 0);
    assert.ok(existsSync(path.join(ctxDir, '.ta', 'replay.jsonl')));

    const diffExit = await runCommand('diff', {});
    assert.equal(diffExit, 0, 'diff should report 100% parity for a mechanical port');

    const revertExit = await runCommand('revert', {});
    assert.equal(revertExit, 0);
    assert.ok(!existsSync(path.join(ctxDir, 'lib.ts')), 'revert should remove the ported file');
    assert.equal(readFileSync(path.join(ctxDir, 'lib.js'), 'utf8'), demo, 'original source must be untouched');
  } finally {
    rmSync(ctxDir, { recursive: true, force: true });
  }
});
