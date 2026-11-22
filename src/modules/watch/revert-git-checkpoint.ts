import path from 'node:path';
import type { CliContext, CommandSpec, Module } from '../../types.js';
import { nowIso, spawnAsync, writeJson } from '../../util.js';

/**
 * revert-git-checkpoint — the `ta checkpoint` command: detects a git repo
 * (rev-parse --is-inside-work-tree), then `git add -A .` + `git commit -m
 * 'ta: checkpoint'`, recording the HEAD hash in .ta/checkpoint.json; a
 * clean tree skips the commit honestly, and --restore <hash> rewinds with
 * `git reset --hard`.
 */

const HASH_RE = /^[0-9a-f]{7,40}$/;

const checkpointCommand: CommandSpec = {
  name: 'checkpoint',
  summary: 'Snapshot the tree with git (add -A + commit) and record the hash in .ta/checkpoint.json; --restore <hash> rewinds with git reset --hard.',
  usage: 'ta checkpoint [--restore <hash>] [--message <msg>]',
  run: async (args, ctx: CliContext) => {
    const root = ctx.config.root;
    const cpFile = path.join(ctx.config.artifactsDir, 'checkpoint.json');
    const git = (gargs: string[], timeoutMs = 60_000): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> =>
      spawnAsync('git', gargs, { cwd: root, timeoutMs });

    // repo-detect: no repository → skip with a note (never fail)
    const probe = await git(['rev-parse', '--is-inside-work-tree'], 15_000);
    const isRepo = probe.code === 0 && probe.stdout.trim() === 'true';
    if (!isRepo) {
      ctx.log.warn(`not a git repository (${root}) — checkpoint skipped; run \`git init\` to enable snapshots`);
      await writeJson(cpFile, { version: 1, ts: nowIso(), root, skipped: true, reason: 'not inside a git work tree' });
      return 0;
    }

    // restore-hard: rewind to a recorded hash
    const restore = typeof args.flags.restore === 'string' ? String(args.flags.restore).trim() : null;
    if (restore !== null) {
      if (!HASH_RE.test(restore)) {
        ctx.log.error(`--restore wants a git commit hash (7-40 hex chars), got '${restore}'`);
        return 2;
      }
      const reset = await git(['reset', '--hard', restore]);
      await writeJson(cpFile, { version: 1, ts: nowIso(), root, action: 'restore', hash: restore, exit: reset.code, timedOut: reset.timedOut });
      if (reset.code !== 0) {
        ctx.log.error(`git reset --hard ${restore} failed (exit ${reset.code}): ${reset.stderr.trim().split('\n')[0] ?? ''}`);
        return 1;
      }
      ctx.log.info(`restored hard to ${restore} — uncommitted work discarded (restore-hard)`);
      return 0;
    }

    // commit-checkpoint: add everything, commit, record the hash
    const message = typeof args.flags.message === 'string' && args.flags.message.length > 0 ? String(args.flags.message) : 'ta: checkpoint';
    await git(['add', '-A', '.']);
    const commit = await git(['commit', '-m', message]);
    const head = await git(['rev-parse', 'HEAD'], 15_000);
    const hash = head.stdout.trim();
    const clean = commit.code !== 0 && /nothing to commit|nothing added to commit|no changes added to commit/i.test(commit.stdout + commit.stderr);

    if (commit.code !== 0 && !clean) {
      ctx.log.error(`git commit failed (exit ${commit.code}): ${commit.stderr.trim().split('\n')[0] ?? ''}`);
      await writeJson(cpFile, { version: 1, ts: nowIso(), root, action: 'checkpoint', committed: false, hash: hash || null, error: true });
      return 1;
    }

    await writeJson(cpFile, {
      version: 1,
      ts: nowIso(),
      root,
      action: 'checkpoint',
      committed: commit.code === 0,
      skippedClean: clean,
      hash,
      message,
    });
    if (clean) {
      ctx.log.info(`working tree clean — no checkpoint commit made, HEAD stays ${hash || '(unknown)'} (skip-clean)`);
    } else {
      ctx.log.info(`checkpoint committed: ${hash} — recorded in ${cpFile}; restore with \`ta checkpoint --restore ${hash}\``);
    }
    return 0;
  },
};

const m: Module = {
  id: 'revert-git-checkpoint',
  name: 'Git Checkpoint',
  category: 'watch',
  description: 'The `ta checkpoint` command snapshots the tree with git add -A plus a checkpoint commit (hash recorded in .ta/checkpoint.json), skips cleanly outside a repo or on a clean tree, and rewinds via git reset --hard with --restore.',
  keywords: ['git', 'checkpoint', 'snapshot', 'restore', 'revert'],
  features: [
    { id: 'revert-git-checkpoint:commit-checkpoint', name: 'Commit checkpoint', description: 'Runs git add -A . then git commit -m "ta: checkpoint" and records the resulting HEAD hash in .ta/checkpoint.json.', kind: 'command' },
    { id: 'revert-git-checkpoint:repo-detect', name: 'Repo detect', description: 'git rev-parse --is-inside-work-tree gates everything: outside a repository the checkpoint is skipped with a note, not an error.', kind: 'command' },
    { id: 'revert-git-checkpoint:restore-hard', name: 'Restore hard', description: '--restore <hash> validates the hash shape (7-40 hex) and rewinds with git reset --hard, recording the action in checkpoint.json.', kind: 'command' },
    { id: 'revert-git-checkpoint:skip-clean', name: 'Skip clean', description: 'When the tree is clean the commit is honestly skipped ("nothing to commit") and the current HEAD is recorded as the checkpoint.', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(checkpointCommand);
  },
};

export default m;
