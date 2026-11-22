import path from 'node:path';
import { promises as fsp } from 'node:fs';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * profile-covered-by — the fast-anything coverage rule as a gate check: an
 * optimization claim is only covered when the declared target frame's subtree
 * accounts for >= 90% of attributed time. V8 pseudo-frames ((root),
 * (garbage collector), (program), (idle)...) are exempted from the
 * denominator so engine noise never fails a real target.
 */

type Fn = { key: string; name: string; selfMs: number };
type Edge = { caller: string; callee: string; selfMs: number };
type ProfArt = { totalMs?: number; functions?: Fn[]; edges?: Edge[] };

const ROOT = '(root)';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const r2 = (v: number): number => Math.round(v * 100) / 100;

function res(check: string, status: CheckResult['status'], severity: CheckResult['severity'], summary: string, details: string[]): CheckResult {
  return { check, status, severity, summary, details };
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function readArt(gctx: GateContext): Promise<ProfArt | null> {
  try {
    const v: unknown = JSON.parse(await fsp.readFile(path.join(gctx.config.artifactsDir, 'profile-cpuprof.json'), 'utf8'));
    return isObj(v) ? (v as ProfArt) : null;
  } catch {
    return null;
  }
}

/** Pick the target function: exact key, then exact name, then key substring. */
function findTarget(fns: Fn[], want: string): Fn | null {
  const byKey = fns.find((f) => f.key === want);
  if (byKey) return byKey;
  const byName = fns.find((f) => f.name === want);
  if (byName) return byName;
  return fns.find((f) => f.key.includes(want)) ?? null;
}

const m: Module = {
  id: 'profile-covered-by',
  name: 'Covered-By Rule',
  category: 'profile',
  description: 'Gate check enforcing the fast-anything covered-by rule: the declared target frame must cover at least 90% of attributed self time (V8 pseudo-frames exempted) before an optimization is considered covered.',
  keywords: ['coverage', 'fast-anything', 'gate', 'profile', 'optimization'],
  features: [
    { id: 'profile-covered-by:cover-check', name: 'Cover check', description: 'Computes the target subtree share of attributed time from the profile artifact caller->callee edges, cycle-safely.', kind: 'check' },
    { id: 'profile-covered-by:ninety-pct', name: '90% rule', description: 'Fails the verdict below 90% coverage; the threshold is configurable as coveredByThreshold in ta.config.json.', kind: 'check' },
    { id: 'profile-covered-by:exemptions', name: 'Exemptions', description: 'Subtracts V8 pseudo-frames (names wrapped in parentheses, e.g. (garbage collector), (program), (idle)) from the denominator before judging coverage.', kind: 'check' },
    { id: 'profile-covered-by:verdict', name: 'Verdict', description: 'Pass/warn verdict names the target, the covered percentage, the exempted milliseconds, and the top uncovered offender functions.', kind: 'check' },
  ],
  register(ctx) {
    const coveredCheck: GateCheck = {
      id: 'profile-covered-by:coverage',
      name: 'Covered-by coverage audit',
      severity: 'warn',
      description: 'coveredByTarget must cover >= coveredByThreshold (default 0.9) of the non-exempt attributed time in .ta/profile-cpuprof.json.',
      run: async (gctx: GateContext): Promise<CheckResult> => {
        const id = 'profile-covered-by:coverage';
        try {
          const art = await readArt(gctx);
          if (art === null) return res(id, 'skip', 'warn', 'no .ta/profile-cpuprof.json — run `ta prof` first (cover-check needs a profile)', []);
          const fns = Array.isArray(art.functions) ? art.functions : [];
          const edges = Array.isArray(art.edges) ? art.edges : [];
          const totalMs = typeof art.totalMs === 'number' ? art.totalMs : 0;
          if (fns.length === 0 || totalMs <= 0) return res(id, 'skip', 'warn', 'profile artifact carries no attributed samples', []);
          const wantRaw: unknown = gctx.config.raw.coveredByTarget;
          const want = typeof wantRaw === 'string' ? wantRaw : '';
          if (want === '') {
            return res(id, 'skip', 'warn', 'no coveredByTarget configured in ta.config.json — set it to the optimized frame (function name or function@url:line key)', []);
          }
          const target = findTarget(fns, want);
          if (target === null) return res(id, 'warn', 'warn', `coveredByTarget "${want}" not present in the profile artifact — check the spelling against the hotspot table`, []);
          const thresholdRaw: unknown = gctx.config.raw.coveredByThreshold;
          const threshold = typeof thresholdRaw === 'number' && thresholdRaw > 0 && thresholdRaw <= 1 ? thresholdRaw : 0.9;
          const self = new Map<string, number>();
          for (const f of fns) self.set(f.key, (self.get(f.key) ?? 0) + f.selfMs);
          const kids = new Map<string, Map<string, number>>();
          for (const e of edges) {
            const km = kids.get(e.caller) ?? new Map<string, number>();
            km.set(e.callee, (km.get(e.callee) ?? 0) + e.selfMs);
            kids.set(e.caller, km);
          }
          const kidsOf = (k: string): Map<string, number> => kids.get(k) ?? new Map<string, number>();
          const exempt = fns.filter((f) => f.name.startsWith('(') || f.name === ROOT);
          const exemptMs = exempt.reduce((acc, f) => acc + f.selfMs, 0);
          const denominator = totalMs - exemptMs;
          if (denominator <= 0) return res(id, 'skip', 'warn', 'all attributed time is exempt pseudo-frame time — nothing judgeable', []);
          const memo = new Map<string, number>();
          const total = (k: string, visiting: Set<string> = new Set()): number => {
            const hit = memo.get(k);
            if (hit !== undefined) return hit;
            if (visiting.has(k)) return 0;
            visiting.add(k);
            let t = self.get(k) ?? 0;
            for (const [child, edgeMs] of kidsOf(k)) t += child === k ? edgeMs : total(child, visiting);
            visiting.delete(k);
            memo.set(k, t);
            return t;
          };
          const coveredMs = total(target.key);
          const coverage = coveredMs / denominator;
          const descendants = new Set<string>([target.key]);
          const queue: string[] = [target.key];
          while (queue.length > 0) {
            const cur = queue.shift() as string;
            for (const child of kidsOf(cur).keys()) {
              if (!descendants.has(child)) {
                descendants.add(child);
                queue.push(child);
              }
            }
          }
          const uncovered = fns
            .filter((f) => !descendants.has(f.key) && !f.name.startsWith('(') && f.selfMs >= 0.01 * totalMs)
            .sort((a, b) => b.selfMs - a.selfMs)
            .slice(0, 5);
          const details: string[] = [
            `target: ${target.key} — subtree ${r2(coveredMs)}ms of ${r2(denominator)}ms non-exempt time`,
            `exemptions: ${exempt.length} pseudo-frame function(s), ${r2(exemptMs)}ms excluded from the denominator`,
            `rule: coverage ${r2(coverage * 100)}% vs threshold ${r2(threshold * 100)}% (fast-anything covered-by)`,
          ];
          for (const f of uncovered) details.push(`uncovered: ${f.name} — self ${r2(f.selfMs)}ms (${r2((f.selfMs / totalMs) * 100)}% of total)`);
          if (coverage >= threshold) {
            return res(id, 'pass', 'warn', `covered-by verdict PASS — target covers ${r2(coverage * 100)}% >= ${r2(threshold * 100)}%`, details);
          }
          return res(id, 'warn', 'warn', `covered-by verdict FAIL — target covers only ${r2(coverage * 100)}% < ${r2(threshold * 100)}%; the uncovered share is where the claim does not apply`, details);
        } catch (err) {
          return res(id, 'fail', 'warn', `internal error: ${errText(err)}`, []);
        }
      },
    };
    ctx.registerCheck(coveredCheck);
  },
};

export default m;
