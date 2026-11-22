import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { sha256Hex } from '../../util.js';

/**
 * fs-atomic-write — exported atomicWriteFile(file, data): writes a temp
 * file in the same directory (.ta-tmp- prefix + pid + counter), then renames
 * it over the target (rename is atomic — fsync deliberately skipped); any
 * failure unlinks the temp file. `ta atomic-check` proves a concurrent
 * reader never observes a mixed 1MB payload (checksum loop).
 */

let tmpCounter = 0;

/** The temp path used by atomicWriteFile: same dir, .ta-tmp- prefix, pid + counter. */
export function tmpPathFor(file: string): string {
  const dir = path.dirname(file);
  const base = path.basename(file);
  return path.join(dir, `.ta-tmp-${process.pid}-${Date.now()}-${tmpCounter++}-${base}`);
}

/** Write-then-rename: the target is either fully old or fully new, never partial. */
export async function atomicWriteFile(file: string, data: string): Promise<void> {
  const tmp = tmpPathFor(file);
  try {
    await fsp.writeFile(tmp, data, 'utf8');
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);    // failure-cleanup: never leave a tmp behind
    throw err;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const atomicCheckCommand: CommandSpec = {
  name: 'atomic-check',
  summary: 'Prove atomic writes: while a 1MB file is rewritten, a concurrent checksum loop only ever sees the old or the new payload — never a mix.',
  usage: 'ta atomic-check',
  run: async (_args, ctx: CliContext) => {
    const dir = path.join(ctx.config.artifactsDir, 'atomic-check');
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    await fsp.mkdir(dir, { recursive: true });
    const failures: string[] = [];

    // pid-suffix: every temp path carries the .ta-tmp-<pid>- prefix
    const tmpName = path.basename(tmpPathFor(path.join(dir, 'blob.bin')));
    if (!tmpName.startsWith(`.ta-tmp-${process.pid}-`)) failures.push(`tmp path lacks the pid suffix: ${tmpName}`);

    const target = path.join(dir, 'blob.bin');
    const oldData = 'OLD!' + 'o'.repeat(1024 * 1024 - 4);          // exactly 1MB
    const newData = 'NEW!' + 'n'.repeat(1024 * 1024 - 4);
    const oldHash = sha256Hex(oldData);
    const newHash = sha256Hex(newData);
    await atomicWriteFile(target, oldData);

    let reads = 0;
    let torn = 0;
    let oldSeen = 0;
    let newSeen = 0;
    let writing = true;

    const readOnce = async (): Promise<void> => {
      const hash = sha256Hex(await fsp.readFile(target));
      reads++;
      if (hash === oldHash) oldSeen++;
      else if (hash === newHash) newSeen++;
      else torn++;
    };
    await readOnce();                                             // guaranteed look at the old version

    const writer = (async (): Promise<void> => {
      for (let i = 0; i < 12; i++) await atomicWriteFile(target, i % 2 === 0 ? newData : oldData);
      writing = false;
    })();

    while (writing && reads < 500) await readOnce();               // checksum-loop races the writer
    await writer;
    await readOnce();                                             // guaranteed look at the final version

    if (torn !== 0) failures.push(`torn reads observed: ${torn}/${reads} (partial file was observable)`);
    if (oldSeen === 0 || newSeen === 0) failures.push(`reader never saw both versions (old=${oldSeen}, new=${newSeen})`);

    // failure-cleanup: renaming over an existing directory fails; the tmp file must be unlinked
    const blocked = path.join(dir, 'blocked-target');
    await fsp.mkdir(blocked, { recursive: true });
    let threw = false;
    try { await atomicWriteFile(blocked, 'must fail'); } catch { threw = true; }
    if (!threw) failures.push('writing over a directory unexpectedly succeeded (failure path not exercised)');
    const leftovers = (await fsp.readdir(dir)).filter((n) => n.startsWith('.ta-tmp-'));
    if (leftovers.length > 0) failures.push(`failure-cleanup: temp files left behind: ${leftovers.join(', ')}`);

    ctx.log.table([{ writes: '12', reads: String(reads), oldSeen: String(oldSeen), newSeen: String(newSeen), torn: String(torn), tmpLeft: String(leftovers.length) }]);
    if (failures.length) {
      for (const f of failures) ctx.log.error(f);
      return 1;
    }
    ctx.log.info(`atomic write self-test passed: ${reads} concurrent reads saw only whole payloads (checksum loop), tmp files always cleaned up`);
    await sleep(1);
    return 0;
  },
};

const m: Module = {
  id: 'fs-atomic-write',
  name: 'Atomic Write',
  category: 'watch',
  description: 'Exports atomicWriteFile (same-dir tmp with pid suffix, rename over target, cleanup on failure) and proves via a concurrent 1MB checksum loop that partial files are never observable.',
  keywords: ['atomic', 'write', 'rename', 'tmp', 'crash-safety'],
  features: [
    { id: 'fs-atomic-write:tmp-rename', name: 'Tmp + rename', description: 'Data lands in a temp file in the target directory, then rename(2) swaps it in atomically — no fsync, by design.', kind: 'utility' },
    { id: 'fs-atomic-write:pid-suffix', name: 'Pid suffix', description: 'Temp names carry the .ta-tmp-<pid>-<ts>-<counter> prefix so concurrent processes never collide on the same temp path.', kind: 'utility' },
    { id: 'fs-atomic-write:failure-cleanup', name: 'Failure cleanup', description: 'If the write or rename fails, the temp file is unlinked before the error re-throws; the check asserts no .ta-tmp-* survivors.', kind: 'utility' },
    { id: 'fs-atomic-write:checksum-loop', name: 'Checksum loop', description: '`ta atomic-check` rewrites a 1MB file 12 times while a reader loop checksums it: only the exact old or new hash is ever observed.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(atomicCheckCommand);
  },
};

export default m;
