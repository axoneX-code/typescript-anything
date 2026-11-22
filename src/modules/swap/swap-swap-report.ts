import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection, ReportContext } from '../../types.js';

/**
 * swap-swap-report — the post-swap summary section of `ta report`. It
 * prefers the .ta/swap-report.json artifact written by the swap executor
 * and otherwise derives a best-effort view from the port manifest and the
 * diff artifact: files touched, diff stats, a rollback pointer (the
 * `ta unmark` command that strips swap-* markers), and a verify link.
 */

interface SwapReportFile {
  filesTouched?: number;
  diff?: { total?: number; equal?: number; divergent?: number; errors?: number };
  rollback?: { command?: string; markerId?: string };
  generatedAt?: string;
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function num(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function manifestFiles(artifacts: ReportContext['artifacts']): number | null {
  const man = artifacts.manifest;
  if (typeof man !== 'object' || man === null || Array.isArray(man)) return null;
  const files: unknown = (man as Record<string, unknown>).files;
  return Array.isArray(files) ? files.length : null;
}

const section: ReporterSection = {
  id: 'swap-report',
  title: 'Swap report',
  order: 700,
  description: 'Post-swap summary: files touched, diff stats, rollback pointer, and a verify link, from .ta/swap-report.json or derived artifacts.',
  render: (rctx): string => {
    const artDir = path.resolve(rctx.projectRoot, rctx.config.artifactsDir);
    const swap = readJson(path.join(artDir, 'swap-report.json'));
    const report: SwapReportFile = swap === null ? {} : {
      filesTouched: num(swap['filesTouched']) ?? undefined,
      diff: swap['diff'] !== undefined && typeof swap['diff'] === 'object' && swap['diff'] !== null && !Array.isArray(swap['diff'])
        ? (swap['diff'] as NonNullable<SwapReportFile['diff']>)
        : undefined,
      rollback: swap['rollback'] !== undefined && typeof swap['rollback'] === 'object' && swap['rollback'] !== null && !Array.isArray(swap['rollback'])
        ? (swap['rollback'] as NonNullable<SwapReportFile['rollback']>)
        : undefined,
      generatedAt: typeof swap?.['generatedAt'] === 'string' ? swap['generatedAt'] : undefined,
    };

    const notes: string[] = [];
    const derivedFiles = manifestFiles(rctx.artifacts);
    const filesTouched = report.filesTouched ?? derivedFiles;
    if (report.filesTouched === undefined && filesTouched !== null) notes.push('files touched derived from the port manifest (no .ta/swap-report.json).');
    if (filesTouched === null) notes.push('_No swap artifact yet — run the swap commands (`ta swap-plan`, port transforms) to fill this section._');

    const diffArtifact = rctx.artifacts.diff;
    const diffStats = diffArtifact ?? report.diff;
    const equal = num(diffStats?.equal) ?? 0;
    const divergent = num(diffStats?.divergent) ?? 0;
    const errors = num(diffStats?.errors) ?? 0;
    const total = num(diffStats?.total) ?? equal + divergent + errors;
    if (!diffArtifact && report.diff === undefined) notes.push('diff stats unavailable — run `ta record` + `ta replay` + `ta diff` after the swap.');

    const rollback = report.rollback ?? {
      command: 'ta unmark --file <path>',
      markerId: 'swap-import-rewriter:rewrites',
    };
    const rollbackCommand = typeof rollback.command === 'string' && rollback.command !== ''
      ? rollback.command
      : 'ta unmark --file <path>';
    const rollbackMarker = typeof rollback.markerId === 'string' && rollback.markerId !== ''
      ? rollback.markerId
      : 'swap-* (any swap-family marker id)';
    const verifyLink = diffArtifact !== undefined
      ? `\`ta diff\` — ${total} case(s) replayed, ${divergent} divergent, ${errors} error(s)`
      : '`ta record` → `ta replay` → `ta diff` (run after the swap to verify behavioral parity)';

    const L: string[] = [];
    L.push('### Swap report');
    L.push('');
    L.push('| metric | value |');
    L.push('| --- | --- |');
    L.push(`| files touched | ${filesTouched === null ? '—' : String(filesTouched)} |`);
    L.push(`| cases replayed | ${String(total)} |`);
    L.push(`| equal / divergent / errors | ${equal} / ${divergent} / ${errors} |`);
    L.push(`| swap artifact generated | ${report.generatedAt ?? 'not recorded'} |`);
    L.push('');
    L.push(`- **rollback pointer:** strip marker id \`${rollbackMarker}\``);
    L.push('');
    L.push('```text');
    L.push(`# rollback: byte-exact restore (original .js sources are never modified by a swap)`);
    L.push(`${rollbackCommand}`);
    L.push('```');
    L.push('');
    L.push(`- **verify link:** ${verifyLink}`);
    if (notes.length > 0) {
      L.push('');
      for (const n of notes) L.push(`- ${n}`);
    }
    L.push('');
    L.push('_Source: .ta/swap-report.json, .ta/manifest.json, and .ta/diff.json._');
    return L.join('\n');
  },
};

const m: Module = {
  id: 'swap-swap-report',
  name: 'Swap Report',
  category: 'swap',
  description: 'Adds a post-swap summary section to `ta report`: files touched, diff stats, a rollback pointer (the `ta unmark` command plus marker id), and a verify link, with graceful notes when artifacts are missing.',
  keywords: ['swap', 'report', 'rollback', 'verify', 'summary'],
  features: [
    { id: 'swap-swap-report:files-touched', name: 'Files touched', description: 'Reports the number of files the swap touched, preferring .ta/swap-report.json and falling back to the port manifest count, never guessing silently.', kind: 'report' },
    { id: 'swap-swap-report:diff-stats', name: 'Diff stats', description: 'Renders equal/divergent/error counts (and the replayed total) from the diff artifact or the swap-report diff block, with an explicit unavailable note.', kind: 'report' },
    { id: 'swap-swap-report:rollback-pointer', name: 'Rollback pointer', description: 'Emits the exact `ta unmark` command and marker id that byte-exactly reverts the swap (default: strip swap-* marker blocks).', kind: 'report' },
    { id: 'swap-swap-report:verify-link', name: 'Verify link', description: 'Points at the verification path (`ta diff` with its live counts, or the record → replay → diff sequence when no diff artifact exists yet).', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(section);
  },
};

export default m;
