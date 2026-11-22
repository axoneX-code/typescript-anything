import type { DiffRule, Module, Rng } from '../../types.js';

/**
 * Cyclic-structure comparison for `ta diff`.
 *
 * Self-referential structures reach plugin rules BEFORE the core engine's own
 * cycle guard, so a naive rule would recurse forever. This rule claims pairs
 * where either side is cyclic (plain objects / arrays only) and applies
 * LIMITED-DEPTH structural equality:
 *
 * - children are compared through `recurse`, so the full rule chain (float
 *   tolerance, key order, …) applies at every level;
 * - an in-progress pair WeakMap breaks re-entrant edges (assume-equal on the
 *   way up, the same strategy the core uses);
 * - the depth cap (64, matching the default record.maxDepth) treats deeper
 *   cyclic expansion as equal — the documented tradeoff: differences that
 *   only appear beyond the cap are not detected.
 *
 * Cycle detection is an iterative DFS with a 2,000-node scan cap and WeakSet
 * result caching, so each object is scanned at most once per process.
 * Cycles inside Map/Set values are not detected (core handles those with its
 * own guard); Map/Set/Date/RegExp/Error are never claimed here.
 */

const DEPTH_CAP = 64;
const SCAN_NODE_CAP = 2000;
const cyclicCache = new WeakSet<object>();
const acyclicCache = new WeakSet<object>();
const inProgress = new WeakMap<object, Set<object>>();

function isContainer(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  if (Array.isArray(v)) return true;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Depth of a diff path, counted by '[' occurrences the engine appends per level. */
function bracketDepth(path: string): number {
  let n = 0;
  for (let i = 0; i < path.length; i++) {
    if (path.charCodeAt(i) === 0x5b) n++;
  }
  return n;
}

function isCyclic(root: unknown): boolean {
  if (!isContainer(root)) return false;
  const r = root as object;
  if (cyclicCache.has(r)) return true;
  if (acyclicCache.has(r)) return false;
  const onPath = new Set<object>([r]);
  const stack: Array<{ node: Record<string, unknown>; keys: string[]; i: number }> = [
    { node: r as Record<string, unknown>, keys: Object.keys(r), i: 0 },
  ];
  let visited = 1;
  let cyclic = false;
  let complete = true;
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    if (frame.i >= frame.keys.length) {
      onPath.delete(frame.node);
      stack.pop();
      continue;
    }
    const key = frame.keys[frame.i]!;
    frame.i++;
    const child = frame.node[key];
    if (isContainer(child)) {
      visited++;
      if (visited > SCAN_NODE_CAP) {
        complete = false; // unknown verdict: do not cache, assume acyclic
        break;
      }
      const c = child as object;
      if (onPath.has(c)) {
        cyclic = true;
        break;
      }
      onPath.add(c);
      stack.push({ node: c as Record<string, unknown>, keys: Object.keys(c), i: 0 });
    }
  }
  if (complete) (cyclic ? cyclicCache : acyclicCache).add(r);
  return cyclic;
}

const m: Module = {
  id: 'diff-depth-cycle',
  name: 'Depth-Capped Cycle Diff',
  category: 'diff',
  description: 'Bounded-depth structural equality for self- and mutually-referential structures, plus a cyclic-input corpus.',
  keywords: ['cycle', 'self-reference', 'depth', 'recursion', 'corpus'],
  features: [
    { id: 'diff-depth-cycle:cycle-eq', name: 'Cycle equality', description: 'Cyclic pairs compare structurally through recurse with an in-progress pair guard that breaks re-entrant edges without false divergence.', kind: 'detector' },
    { id: 'diff-depth-cycle:depth-cap', name: 'Depth cap', description: 'Beyond 64 levels of cyclic expansion the rule assumes equality — documented limited-depth tradeoff mirroring record.maxDepth.', kind: 'detector' },
    { id: 'diff-depth-cycle:self-ref-gen', name: 'Self-reference generator', description: 'Corpus objects with o.self = o plus randomized leaf payloads for cycle-aware diffing under fuzz.', kind: 'corpus' },
    { id: 'diff-depth-cycle:mutual-ref-gen', name: 'Mutual-reference generator', description: 'Corpus pairs wired x.peer = y / y.peer = x and self-containing arrays for mutual-reference coverage.', kind: 'corpus' },
  ],
  register(ctx) {
    const log = ctx.log;
    const rule: DiffRule = {
      id: 'diff-depth-cycle',
      name: 'Depth-capped cyclic comparison',
      description: 'Limited-depth structural equality for cyclic plain objects and arrays.',
      applies(a, b) {
        if (!isContainer(a) || !isContainer(b)) return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false; // same kind only
        return isCyclic(a) || isCyclic(b);
      },
      compare(a, b, path, recurse) {
        if (bracketDepth(path) >= DEPTH_CAP) {
          log.debug(`[diff-depth-cycle] ${path}: depth cap ${DEPTH_CAP} reached — assuming equal beyond the cap`);
          return true;
        }
        if (Object.is(a, b)) return true;
        const A = a as object;
        const B = b as object;
        let seen = inProgress.get(A);
        if (!seen) {
          seen = new Set();
          inProgress.set(A, seen);
        }
        if (seen.has(B)) return true; // re-entrant edge: assume equal on the way up
        seen.add(B);
        try {
          if (Array.isArray(a)) {
            const aa = a as unknown[];
            const bb = b as unknown[];
            if (aa.length !== bb.length) return false;
            for (let i = 0; i < aa.length; i++) {
              if (!recurse(aa[i], bb[i], `${path}[${i}]`)) return false;
            }
            return true;
          }
          const A2 = a as Record<string, unknown>;
          const B2 = b as Record<string, unknown>;
          const ka = Object.keys(A2).sort();
          const kb = Object.keys(B2).sort();
          if (ka.length !== kb.length) return false;
          for (let i = 0; i < ka.length; i++) {
            if (ka[i] !== kb[i]) return false;
            const key = ka[i]!;
            if (!recurse(A2[key], B2[key], `${path}['${key}']`)) return false;
          }
          return true;
        } finally {
          seen.delete(B);
        }
      },
    };
    ctx.registerDiffRule(rule);

    ctx.registerCorpus({
      id: 'diff-depth-cycle:cyclic',
      name: 'Cyclic structures',
      category: 'diff',
      description: 'Self-referential, mutually-referential, and self-containing-array inputs.',
      generate(rng: Rng): unknown {
        const kind = rng.pick(['self', 'mutual', 'array'] as const);
        const leaf = rng.int(0, 999);
        if (kind === 'self') {
          const o: Record<string, unknown> = { leaf, tag: rng.string(rng.int(1, 6)) };
          o.self = o;
          return o;
        }
        if (kind === 'mutual') {
          const x: Record<string, unknown> = { leaf };
          const y: Record<string, unknown> = { leaf: leaf + 1, tag: rng.hex(3) };
          x.peer = y;
          y.peer = x;
          return x;
        }
        const arr: unknown[] = [leaf, rng.bool()];
        arr.push(arr);
        return arr;
      },
    });
  },
};

export default m;
