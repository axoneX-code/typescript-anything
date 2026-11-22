import type { CheckResult, GateCheck, GateContext, Module, ModuleContext } from '../../types.js';

/**
 * ci-matrix-strategy — a gate check that plans the CI matrix: the os list
 * (validated against known GitHub runner labels), the runtimes the repo shape
 * implies (node always; deno/bun when their manifests exist), Node majors
 * derived from package.json engines.node, a shard count, and a fail-fast
 * recommendation. The plan lands in the shared store for other ci modules.
 */

const KNOWN_OSES = ['ubuntu-latest', 'ubuntu-24.04', 'ubuntu-22.04', 'macos-latest', 'macos-14', 'windows-latest'];
const KNOWN_NODE_MAJORS = [18, 20, 22, 24];

type MatrixPlan = {
  os: string[];
  runtimes: string[];
  node: number[];
  engines: string;
  shards: number;
  failFast: boolean;
  legs: number;
  notes: string[];
};

function res(check: string, status: CheckResult['status'], summary: string, details: string[]): CheckResult {
  return { check, status, severity: 'warn', summary, details };
}

function ciSection(raw: Record<string, unknown>): Record<string, unknown> {
  const v = raw['ci'];
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function plannedOs(ci: Record<string, unknown>): string[] {
  const raw = ci['os'];
  if (typeof raw === 'string' && raw.trim()) {
    const out: string[] = [];
    for (const part of raw.split(',')) {
      const os = part.trim();
      if (os && !out.includes(os)) out.push(os);
    }
    if (out.length > 0) return out;
  }
  if (Array.isArray(raw)) {
    const out = raw.filter((o): o is string => typeof o === 'string' && o.trim() !== '').map((o) => o.trim());
    if (out.length > 0) return out;
  }
  return ['ubuntu-latest'];
}

function majorsFromRange(range: string): { floor: number | null; ceil: number | null } {
  let floor: number | null = null;
  let ceil: number | null = null;
  for (const token of range.split(/\s+|,+/)) {
    const mm = /^(>=|>|<=|<|~|\^|=)?\s*(\d+)/.exec(token);
    if (!mm) continue;
    const op = mm[1] ?? '';
    const major = Number.parseInt(mm[2], 10);
    if (op === '<') ceil = ceil === null ? major - 1 : Math.min(ceil, major - 1);
    else if (op === '<=') ceil = ceil === null ? major : Math.min(ceil, major);
    else if (op === '>') floor = floor === null ? major + 1 : Math.max(floor, major + 1);
    else if (op === '=') {
      floor = floor === null ? major : Math.max(floor, major);
      ceil = ceil === null ? major : Math.min(ceil, major);
    } else floor = floor === null ? major : Math.max(floor, major);
  }
  return { floor, ceil };
}

function planMatrix(gctx: GateContext): MatrixPlan {
  const ci = ciSection(gctx.config.raw);
  const os = plannedOs(ci);
  const notes: string[] = [];
  let files: string[] = [];
  try {
    files = gctx.listFiles('.', () => true);
  } catch {
    files = [];
  }
  const runtimes = ['node'];
  if (files.some((f) => /^deno\.jsonc?$|^deno\.lock$/.test(f))) runtimes.push('deno');
  if (files.some((f) => /^bun\.(?:lockb|lock)$|^bunfig\.toml$/.test(f))) runtimes.push('bun');
  let engines = '';
  try {
    const pkg = JSON.parse(gctx.readFileText('package.json') ?? '{}') as { engines?: { node?: unknown } };
    if (typeof pkg.engines?.node === 'string') engines = pkg.engines.node.trim();
  } catch {
    /* unreadable package.json — engines stay empty */
  }
  let node: number[] = [];
  if (engines) {
    const { floor, ceil } = majorsFromRange(engines);
    node = KNOWN_NODE_MAJORS.filter((n) => (floor === null || n >= floor) && (ceil === null || n <= ceil));
    if (node.length === 0) notes.push(`engines.node '${engines}' excludes every known major (18/20/22/24) — falling back to 20/22`);
  } else {
    notes.push('no engines.node in package.json — defaulting the Node legs to 20/22');
  }
  if (node.length === 0) node = [20, 22];
  const sRaw = ci['shards'];
  const shards = typeof sRaw === 'number' && Number.isFinite(sRaw) && sRaw >= 1 && sRaw <= 8 ? Math.floor(sRaw) : 2;
  const legs = os.length * node.length + os.length * (runtimes.length - 1);
  return { os, runtimes, node, engines, shards, failFast: legs <= 4, legs, notes };
}

const m: Module = {
  id: 'ci-matrix-strategy',
  name: 'Matrix Strategy',
  category: 'ci',
  description: 'A gate check that plans the OS × runtime × Node CI matrix from package.json engines and repo shape, recommending shard counts and a fail-fast policy.',
  keywords: ['matrix', 'strategy', 'os', 'node', 'shards', 'fail-fast', 'plan'],
  features: [
    { id: 'ci-matrix-strategy:os-list', name: 'OS list', description: 'Resolves the os list from the ci.os config (comma string or array) with a ubuntu-latest default, and flags labels outside the known GitHub runner table.', kind: 'policy' },
    { id: 'ci-matrix-strategy:runtimes', name: 'Runtimes', description: 'Detects runtimes from repo shape — node always, plus deno (deno.json/lock) and bun (bun.lockb/bunfig.toml) when their manifests exist — and counts their extra matrix legs.', kind: 'detector' },
    { id: 'ci-matrix-strategy:shards', name: 'Shards', description: 'Applies the ci.shards count (default 2) to the planned legs and reports ceil(legs/shards) legs per shard.', kind: 'policy' },
    { id: 'ci-matrix-strategy:fail-fast', name: 'Fail-fast', description: 'Recommends strategy.fail-fast: false once the plan exceeds 4 legs, and flags plans above 24 legs as a cost explosion with a warn status.', kind: 'policy' },
  ],
  register(ctx: ModuleContext) {
    const store = ctx.store;
    const check: GateCheck = {
      id: 'ci-matrix-strategy:matrix-plan',
      name: 'CI matrix strategy plan',
      severity: 'warn',
      description: 'Plans os × runtime × node matrix legs from engines and repo shape; recommends shards and fail-fast.',
      run(gctx: GateContext): CheckResult {
        const id = 'ci-matrix-strategy:matrix-plan';
        try {
          const plan = planMatrix(gctx);
          try {
            store.set('ci-matrix-strategy:plan', plan);
          } catch {
            /* store unavailable — the check result still carries the plan */
          }
          const details = [
            `os: ${plan.os.join(', ')} (${plan.os.filter((o) => !KNOWN_OSES.includes(o)).length} unknown label(s))`,
            `runtimes: ${plan.runtimes.join(' + ')} — deno/bun add ${plan.os.length * (plan.runtimes.length - 1)} os-only legs`,
            `node: ${plan.node.join(', ')} (from engines.node '${plan.engines || '(absent — default legs)'}')`,
            `shards: ${plan.shards} → ${Math.ceil(plan.legs / plan.shards)} legs per shard`,
            `fail-fast: ${plan.failFast ? 'true is acceptable at this size' : `false recommended at ${plan.legs} legs`}`,
            `total legs: ${plan.legs} (os×node for node + os legs for deno/bun)`,
            ...plan.notes,
          ];
          const status: CheckResult['status'] = plan.legs > 24 || plan.os.some((o) => !KNOWN_OSES.includes(o)) ? 'warn' : 'pass';
          return res(id, status, `matrix planned: ${plan.os.length} os × ${plan.node.length} node${plan.runtimes.length > 1 ? ` + ${plan.runtimes.length - 1} extra runtime(s)` : ''} = ${plan.legs} legs`, details);
        } catch (err) {
          return res(id, 'fail', `internal error: ${err instanceof Error ? err.message : String(err)}`, []);
        }
      },
    };
    ctx.registerCheck(check);
  },
};

export default m;
