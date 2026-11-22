import { promises as fsp } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import path from 'node:path';
import type { Module, ResolvedConfig } from '../../types.js';

const ARCHIVE_RE = /^cases-\d{8}-\d{6}-[0-9a-f]{3}\.jsonl\.gz$/;
const HISTORY_LIMIT = 40;

function archiveName(dir: string): string {
  const d = new Date();
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const stamp = `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  const tag = Math.random().toString(16).slice(2, 5);
  return path.join(dir, `cases-${stamp}-${tag}.jsonl.gz`);
}

async function readJsonQuiet(file: string): Promise<Record<string, unknown> | null> {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, file);
}

const m: Module = {
  id: 'record-rotation-retention',
  name: 'Rotation & Retention',
  category: 'record',
  description: 'Rotates oversized cases.jsonl evidence into gzip archives, enforces an archive retention list and disk quota, and records every decision in .ta/rotation.json.',
  keywords: ['rotation', 'gzip', 'retention', 'quota', 'archive'],
  features: [
    { id: 'record-rotation-retention:gzip-rotation', name: 'Gzip rotation', description: 'When cases.jsonl exceeds the threshold it is archived to .ta/cases-<timestamp>.jsonl.gz via zlib gzipSync, integrity-verified by gunzipping back to the original byte length.', kind: 'hook' },
    { id: 'record-rotation-retention:size-threshold', name: 'Size threshold', description: 'Rotation triggers above TA_ROTATE_MB (default 2MB); with TA_ROTATE_TRUNCATE=1 the original file is emptied only after the archive passes its integrity check.', kind: 'policy' },
    { id: 'record-rotation-retention:retention-list', name: 'Retention list', description: 'Keeps the newest TA_RETENTION (default 8) archives per run and prunes older ones, tracked in rotation.json history.', kind: 'policy' },
    { id: 'record-rotation-retention:disk-quota-audit', name: 'Disk quota audit', description: 'Sums archive bytes against TA_DISK_QUOTA_MB (default 64MB) and prunes oldest-first when the quota is exceeded, recording what was removed.', kind: 'detector' },
  ],
  register(ctx) {
    const config = ctx.config as ResolvedConfig;
    ctx.on('record:after', async () => {
      try {
        const dir = config.artifactsDir;
        const casesFile = path.join(dir, 'cases.jsonl');
        let bytes = 0;
        try {
          bytes = (await fsp.stat(casesFile)).size;
        } catch {
          return; // nothing recorded — nothing to rotate
        }
        const thresholdBytes = Math.max(65536, Number(process.env['TA_ROTATE_MB'] ?? 0) * 1048576 || 2 * 1048576);
        const retention = Math.max(1, Number(process.env['TA_RETENTION'] ?? 0) || 8);
        const quotaBytes = Math.max(1048576, Number(process.env['TA_DISK_QUOTA_MB'] ?? 0) * 1048576 || 64 * 1048576);
        const rotationFile = path.join(dir, 'rotation.json');
        const prev = await readJsonQuiet(rotationFile);
        const rotations =
          prev && Array.isArray(prev['rotations'])
            ? (prev['rotations'] as Array<Record<string, unknown>>).slice(-(HISTORY_LIMIT - 1))
            : [];

        let rotated: Record<string, unknown> | null = null;
        let truncated = false;
        if (bytes > thresholdBytes) {
          const text = await fsp.readFile(casesFile, 'utf8');
          const originalBytes = Buffer.byteLength(text, 'utf8');
          const gz = gzipSync(Buffer.from(text, 'utf8'), { level: 6 });
          const target = archiveName(dir);
          await fsp.mkdir(path.dirname(target), { recursive: true });
          await fsp.writeFile(target, gz);
          if (gunzipSync(gz).length !== originalBytes) {
            throw new Error(`gzip integrity mismatch for ${path.basename(target)}`);
          }
          rotated = {
            file: path.basename(target),
            originalBytes,
            gzBytes: gz.length,
            ratio: Number((gz.length / Math.max(originalBytes, 1)).toFixed(3)),
            at: new Date().toISOString(),
          };
          rotations.push(rotated);
          if (process.env['TA_ROTATE_TRUNCATE'] === '1') {
            await fsp.writeFile(casesFile, '', 'utf8');
            truncated = true;
          }
        }

        // retention + disk-quota enforcement over existing archives (name order = time order)
        let entries: string[] = [];
        try {
          entries = (await fsp.readdir(dir)).filter((n) => ARCHIVE_RE.test(n)).sort();
        } catch {
          // artifacts dir vanished — nothing to prune
        }
        const prunedByRetention: string[] = [];
        while (entries.length > retention) {
          const gone = entries.shift();
          if (!gone) break;
          await fsp.rm(path.join(dir, gone), { force: true });
          prunedByRetention.push(gone);
        }
        let archiveBytes = 0;
        for (const n of entries) {
          try {
            archiveBytes += (await fsp.stat(path.join(dir, n))).size;
          } catch {
            // archive vanished between readdir and stat
          }
        }
        const prunedByQuota: string[] = [];
        while (archiveBytes > quotaBytes && entries.length > 1) {
          const gone = entries.shift();
          if (!gone) break;
          try {
            archiveBytes -= (await fsp.stat(path.join(dir, gone))).size;
            await fsp.rm(path.join(dir, gone), { force: true });
            prunedByQuota.push(gone);
          } catch {
            // ignore races with concurrent pruners
          }
        }
        const report = {
          generatedAt: new Date().toISOString(),
          thresholdBytes,
          retention,
          quotaBytes,
          casesBytes: bytes,
          rotated: rotated ? rotated['file'] : null,
          truncatedOriginal: truncated,
          retainedArchives: entries.length,
          archiveBytes,
          prunedByRetention,
          prunedByQuota,
          lastRotation: rotated,
          rotations,
        };
        await writeJsonAtomic(rotationFile, report);
        if (rotated) {
          ctx.log.info(
            `rotation: ${String(rotated['file'])} (${bytes} -> ${String(rotated['gzBytes'])} bytes, ratio ${String(rotated['ratio'])})`,
          );
        }
      } catch (err) {
        ctx.log.warn(`record-rotation-retention failed: ${String(err)}`);
      }
    });
  },
};

export default m;
