import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { Module, ReportContext, ReporterSection } from '../../types.js';

/**
 * profile-heap-summary — a snapshot-lite heap report: it parses the newest
 * .ta/heap/*.heapsnapshot (written by `ta inspect --snapshot`) and aggregates
 * self size per constructor, estimates retained size as self + first-level
 * exclusively-retained children, flags suspects, and diffs against the
 * previous snapshot when two exist.
 */

type SnapMeta = { node_fields?: string[]; edge_fields?: string[] };
type SnapFile = { snapshot?: { meta?: SnapMeta; node_count?: number }; nodes?: number[]; edges?: number[]; strings?: string[] };
type Row = { count: number; selfBytes: number; retainedBytes: number };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const mb = (bytes: number): number => Math.round((bytes / 1048576) * 100) / 100;
const MAX_BYTES = 512 * 1024 * 1024;

async function listSnapshots(rctx: ReportContext): Promise<Array<{ file: string; mtimeMs: number; bytes: number }>> {
  const dir = path.join(rctx.config.artifactsDir, 'heap');
  const found: Array<{ file: string; mtimeMs: number; bytes: number }> = [];
  try {
    for (const ent of await fsp.readdir(dir, { withFileTypes: true })) {
      if (!ent.isFile() || !ent.name.endsWith('.heapsnapshot')) continue;
      const st = await fsp.stat(path.join(dir, ent.name));
      if (st.size <= MAX_BYTES) found.push({ file: path.join(dir, ent.name), mtimeMs: st.mtimeMs, bytes: st.size });
    }
  } catch {
    return found;
  }
  return found.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Histogram + first-level exclusive retained estimate per constructor. */
function analyze(snap: SnapFile): { rows: Map<string, Row>; nodeCount: number; edgeCount: number; ok: boolean } {
  const nf = snap.snapshot?.meta?.node_fields ?? [];
  const ef = snap.snapshot?.meta?.edge_fields ?? [];
  const nameOff = nf.indexOf('name');
  const selfOff = nf.indexOf('self_size');
  const edgeCountOff = nf.indexOf('edge_count');
  const toOff = ef.indexOf('to_node');
  if (nameOff < 0 || selfOff < 0 || edgeCountOff < 0 || toOff < 0) return { rows: new Map(), nodeCount: 0, edgeCount: 0, ok: false };
  const nodes = snap.nodes ?? [];
  const edges = snap.edges ?? [];
  const strings = snap.strings ?? [];
  const F = nf.length;
  const EF = ef.length;
  const nodeCount = Math.min(typeof snap.snapshot?.node_count === 'number' ? snap.snapshot.node_count : 0, Math.floor(nodes.length / F));
  const name = (i: number): string => (strings.length > 0 ? String(strings[Number(nodes[i * F + nameOff])] ?? '?') : '?');
  const selfBytes = (i: number): number => Number(nodes[i * F + selfOff]) || 0;
  const rows = new Map<string, Row>();
  for (let i = 0; i < nodeCount; i++) {
    const r = rows.get(name(i)) ?? { count: 0, selfBytes: 0, retainedBytes: 0 };
    r.count += 1;
    r.selfBytes += selfBytes(i);
    rows.set(name(i), r);
  }
  const eachEdge = (fn: (src: number, dst: number) => void): number => {
    let e = 0;
    let seen = 0;
    for (let i = 0; i < nodeCount; i++) {
      const ec = Number(nodes[i * F + edgeCountOff]) || 0;
      for (let k = 0; k < ec; k++, e++) {
        const to = Math.floor(Number(edges[e * EF + toOff]) / F);
        if (to >= 0 && to < nodeCount) {
          fn(i, to);
          seen += 1;
        }
      }
    }
    return seen;
  };
  const inDeg = new Int32Array(nodeCount);
  const edgeCount = eachEdge((_s, d) => { inDeg[d] += 1; });
  const srcOf = new Int32Array(nodeCount).fill(-1);
  eachEdge((s, d) => { if (inDeg[d] === 1) srcOf[d] = s; });
  for (let i = 0; i < nodeCount; i++) {
    if (inDeg[i] === 1 && srcOf[i] >= 0) {
      const r = rows.get(name(srcOf[i]));
      if (r) r.retainedBytes += selfBytes(i);
    }
  }
  for (const r of rows.values()) r.retainedBytes += r.selfBytes; // retained estimate = self + exclusive children
  return { rows, nodeCount, edgeCount, ok: true };
}

async function loadSnap(file: string): Promise<SnapFile | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
    return isObj(v) ? (v as SnapFile) : null;
  } catch {
    return null;
  }
}

const heapSection: ReporterSection = {
  id: 'profile-heap-summary',
  title: 'Heap summary (snapshot-lite)',
  order: 640,
  description: 'Constructor histogram, retained estimates, suspects, and previous-snapshot delta from .ta/heap/*.heapsnapshot.',
  render: async (rctx): Promise<string> => {
    const snaps = await listSnapshots(rctx);
    if (snaps.length === 0) return '_No .ta/heap/*.heapsnapshot — run `ta inspect --snapshot` to capture a heap snapshot for the lite summary._';
    const cur = await loadSnap(snaps[0].file as string);
    if (cur === null) return `_Newest snapshot ${path.basename(snaps[0].file as string)} is not readable JSON — re-run \`ta inspect --snapshot\`._`;
    const an = analyze(cur);
    if (!an.ok) return '_Snapshot meta lacks name/self_size/edge_count/to_node fields — unsupported snapshot layout._';
    const totalSelf = [...an.rows.values()].reduce((acc, r) => acc + r.selfBytes, 0);
    if (totalSelf <= 0) return '_Snapshot carries zero self size — nothing to summarize._';
    const top = [...an.rows.entries()].sort((a, b) => b[1].selfBytes - a[1].selfBytes).slice(0, 12);
    const lines: string[] = [];
    lines.push('### Heap summary (snapshot-lite)');
    lines.push('');
    lines.push(`- snapshot \`${path.basename(snaps[0].file as string)}\` — ${an.nodeCount} nodes, ${an.edgeCount} edges, self total ${mb(totalSelf)}MB`);
    lines.push('');
    lines.push('| constructor | objects | self MB | retained MB (est) | self % |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const [name, r] of top) lines.push(`| \`${name}\` | ${r.count} | ${mb(r.selfBytes)} | ${mb(r.retainedBytes)} | ${Math.round((r.selfBytes / totalSelf) * 100)}% |`);
    lines.push('');
    lines.push('- retained estimate = self + first-level exclusively-retained children (nodes whose only in-edge comes from this constructor)');
    const suspects = [...an.rows.entries()].filter(([, r]) => r.retainedBytes >= 0.05 * totalSelf).sort((a, b) => b[1].retainedBytes - a[1].retainedBytes).slice(0, 5);
    if (suspects.length > 0) {
      lines.push(`- **suspects** (retained estimate >= 5% of heap): ${suspects.map(([n, r]) => `\`${n}\` ${mb(r.retainedBytes)}MB`).join(', ')}`);
    } else {
      lines.push('- **suspects**: none — no constructor holds >= 5% of the heap by retained estimate');
    }
    if (snaps.length >= 2) {
      const prev = await loadSnap(snaps[1].file as string);
      const prevAn = prev !== null ? analyze(prev) : { rows: new Map<string, Row>(), ok: false };
      if (prevAn.ok) {
        const growth = [...an.rows.entries()]
          .map(([name, r]) => ({ name, delta: r.selfBytes - (prevAn.rows.get(name)?.selfBytes ?? 0) }))
          .filter((g) => g.delta > 1024)
          .sort((a, b) => b.delta - a.delta)
          .slice(0, 5);
        const news = [...an.rows.keys()].filter((k) => !prevAn.rows.has(k) && (an.rows.get(k)?.selfBytes ?? 0) > 0.01 * totalSelf);
        lines.push(`- **delta vs** \`${path.basename(snaps[1].file as string)}\`: ${growth.length > 0 ? growth.map((g) => `\`${g.name}\` +${mb(g.delta)}MB`).join(', ') : 'no constructor grew > 1KB'}`);
        if (news.length > 0) lines.push(`- new constructors >= 1% self: ${news.map((n) => `\`${n}\``).join(', ')}`);
      } else {
        lines.push(`- **delta**: previous snapshot ${path.basename(snaps[1].file as string)} is unreadable — delta skipped`);
      }
    } else {
      lines.push('- **delta**: only one snapshot on disk — run `ta inspect --snapshot` twice to unlock growth diffing');
    }
    lines.push('');
    lines.push('_Source: .ta/heap/*.heapsnapshot (produced by `ta inspect --snapshot`)._');
    return lines.join('\n');
  },
};

const m: Module = {
  id: 'profile-heap-summary',
  name: 'Heap Summary',
  category: 'profile',
  description: 'Adds a heap snapshot-lite section to the report: per-constructor self histogram, first-level retained estimates, >= 5% suspects, and growth delta against the previous snapshot.',
  keywords: ['heap', 'snapshot', 'retained', 'memory', 'profile'],
  features: [
    { id: 'profile-heap-summary:retained-estimate', name: 'Retained estimate', description: 'Retained size per constructor is estimated as self plus the self size of nodes whose only in-edge comes from it (first-level exclusive retention), computed from the flat nodes/edges arrays.', kind: 'report' },
    { id: 'profile-heap-summary:histogram', name: 'Constructor histogram', description: 'Aggregates object count and self bytes per constructor name via the snapshot strings table and renders the top 12 with self share.', kind: 'report' },
    { id: 'profile-heap-summary:suspects', name: 'Suspects', description: 'Flags constructors whose retained estimate crosses 5% of the heap, the classic leak suspects, and lists the top five.', kind: 'report' },
    { id: 'profile-heap-summary:delta', name: 'Snapshot delta', description: 'When two snapshots exist, diffs per-constructor self size (newest minus previous), reporting growths above 1KB and new constructors above 1% self.', kind: 'report' },
  ],
  register(ctx) {
    ctx.registerReporter(heapSection);
  },
};

export default m;
