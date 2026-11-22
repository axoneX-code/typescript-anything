import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * swap-dry-runner — the `ta swap-plan` command: simulates a swap before
 * anything is written. It resolves the alias map, scans the source tree for
 * import specifiers that hit the alias, walks the relative-import graph to
 * find transitively affected files, scores the risk, and writes the plan to
 * .ta/swap-plan.json. No source file is ever modified — it is a dry run.
 */

interface AliasEntry { from: string; to: string }

const FROM_RE = /\bfrom\s*(['"])([^'"\n]+)\1/g;
const CALL_RE = /\b(?:import|require)\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g;
const SIDE_RE = /^[ \t]*import\s*(['"])([^'"\n]+)\1/gm;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function entriesFrom(v: unknown): AliasEntry[] {
  const out: AliasEntry[] = [];
  if (isRecord(v)) {
    for (const [from, to] of Object.entries(v)) if (typeof to === 'string') out.push({ from, to });
  } else if (Array.isArray(v)) {
    for (const e of v) if (isRecord(e) && typeof e['from'] === 'string' && typeof e['to'] === 'string') out.push({ from: e['from'], to: e['to'] });
  }
  return out;
}

/** alias resolve: exact specifier, or '<from>/sub' handled by the rewriter. */
function resolveAlias(spec: string, aliases: AliasEntry[]): AliasEntry | null {
  for (const a of aliases) {
    if (spec === a.from) return a;
    if (a.from !== '' && spec.startsWith(`${a.from}/`)) return a;
  }
  return null;
}

async function walkFiles(dir: string, out: string[], depth: number): Promise<void> {
  if (depth > 8) return;
  const dirents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of dirents) {
    if (e.name === 'node_modules' || e.name === '.git' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) await walkFiles(full, out, depth + 1);
    else if (e.isFile() && /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(e.name)) out.push(full);
  }
}

function specifiers(text: string): string[] {
  const specs: string[] = [];
  for (const re of [FROM_RE, CALL_RE, SIDE_RE]) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) specs.push(m[2] ?? '');
  }
  return specs;
}

function resolveRelative(spec: string, importerRel: string, fileSet: Set<string>): string | null {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(importerRel), spec));
  const noExt = joined.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/, '');
  for (const cand of [joined, noExt, `${noExt}.ts`, `${noExt}.js`, `${noExt}.tsx`, `${noExt}.jsx`, `${noExt}/index.ts`, `${noExt}/index.js`]) {
    if (fileSet.has(cand)) return cand;
  }
  return null;
}

const planCommand: CommandSpec = {
  name: 'swap-plan',
  summary: 'Dry-run a dependency swap: alias resolution, affected-file graph walk, and a risk score.',
  usage: 'ta swap-plan (--from <spec> --to <spec> | --map <file>) [--src <dir>]',
  description:
    'Simulates swapping a dependency to its port without writing anything: every import specifier that resolves against the alias is counted, the relative-import graph is walked to find transitively affected files, a risk level is derived, and the full plan is written to .ta/swap-plan.json.',
  run: async (args, ctx: CliContext): Promise<number> => {
    const srcDir = typeof args.flags.src === 'string' ? String(args.flags.src) : 'src';
    const fromFlag = typeof args.flags.from === 'string' ? String(args.flags.from) : null;
    const toFlag = typeof args.flags.to === 'string' ? String(args.flags.to) : null;
    const mapFlag = typeof args.flags.map === 'string' ? String(args.flags.map) : null;
    const aliases: AliasEntry[] = [];
    if (mapFlag !== null) {
      const text = await fsp.readFile(path.resolve(ctx.config.root, mapFlag), 'utf8').catch(() => null);
      if (text === null) { ctx.log.error(`swap-plan: cannot read map file ${mapFlag}`); return 1; }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch (err) {
        ctx.log.error(`swap-plan: map file ${mapFlag} is not valid JSON (${err instanceof Error ? err.message : String(err)})`);
        return 1;
      }
      aliases.push(...entriesFrom(parsed)); // map file: record or {from,to}[]
    }
    if (fromFlag !== null && toFlag !== null) aliases.push({ from: fromFlag, to: toFlag });
    if (aliases.length === 0) {
      ctx.log.error('swap-plan requires --from <spec> --to <spec> and/or --map <file>');
      return 2;
    }

    const absSrc = path.resolve(ctx.config.root, srcDir);
    const files: string[] = [];
    await walkFiles(absSrc, files, 0);
    const rels = files.map((f) => path.relative(absSrc, f).replaceAll('\\', '/')).sort();
    const fileSet = new Set(rels);

    const importers = new Map<string, Set<string>>();
    const direct = new Set<string>();
    for (const rel of rels) {
      const text = await fsp.readFile(path.join(absSrc, rel), 'utf8').catch(() => null);
      if (text === null) continue;
      for (const spec of specifiers(text)) {
        if (resolveAlias(spec, aliases) !== null) direct.add(rel); // alias resolve hit
        const dep = resolveRelative(spec, rel, fileSet);
        if (dep !== null) {
          if (!importers.has(dep)) importers.set(dep, new Set<string>());
          importers.get(dep)?.add(rel);
        }
      }
    }

    const queue = [...direct]; // graph walk: BFS up the importer chain from directly affected files
    const affected = new Set<string>(direct);
    while (queue.length > 0) {
      const f = queue.pop() ?? '';
      for (const imp of importers.get(f) ?? []) {
        if (!affected.has(imp)) { affected.add(imp); queue.push(imp); }
      }
    }
    const transitive = [...affected].filter((f) => !direct.has(f));
    const entryAffected = [...affected].some((f) => path.posix.basename(f).startsWith('index.'));
    const score = direct.size + transitive.length * 0.5 + (entryAffected ? 5 : 0);
    const risk = score < 1 ? 'none' : score < 5 ? 'low' : score < 15 ? 'medium' : 'high'; // affected count drives risk

    const plan = {
      generatedAt: new Date().toISOString(),
      dryRun: true,
      aliases,
      srcDir,
      counts: { direct: direct.size, transitive: transitive.length, affected: affected.size },
      risk: { score, level: risk, entryAffected },
      direct: [...direct].sort().slice(0, 50),
      transitive: transitive.sort().slice(0, 50),
      note: 'swap-plan is a simulation — no source files were modified',
    };
    const outPath = path.resolve(ctx.config.root, ctx.config.artifactsDir, 'swap-plan.json');
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');

    ctx.log.table([{ from: aliases[0]?.from ?? '-', to: aliases[0]?.to ?? '-', direct: String(direct.size), transitive: String(transitive.length), affected: String(affected.size), risk }]);
    ctx.log.info(`swap-plan: dry-run complete — ${affected.size} file(s) affected (${direct.size} direct, ${transitive.length} transitive), risk=${risk} (score ${score})`);
    ctx.log.info(`swap-plan: plan written to ${path.relative(ctx.config.root, outPath)}; apply it with the swap port transforms`);
    if (direct.size === 0) ctx.log.warn('swap-plan: no file in the source tree imports the alias — nothing would change');
    return 0;
  },
};

const m: Module = {
  id: 'swap-dry-runner',
  name: 'Dry Runner',
  category: 'swap',
  description: 'Simulates a dependency swap before anything is written (ta swap-plan): alias resolution, an affected-file import-graph walk, an affected count, and a risk level, all recorded to .ta/swap-plan.json.',
  keywords: ['dry-run', 'plan', 'swap', 'graph', 'risk'],
  features: [
    { id: 'swap-dry-runner:alias-resolve', name: 'Alias resolve', description: 'Specifiers are resolved against the alias map (--from/--to or --map file) with exact and subpath matching, the same rule the import rewriter applies.', kind: 'utility' },
    { id: 'swap-dry-runner:graph-walk', name: 'Graph walk', description: 'Relative import specifiers are resolved to files and the importer graph is BFS-walked upward from directly affected files to find every transitively affected consumer.', kind: 'analyzer' },
    { id: 'swap-dry-runner:affected-count', name: 'Affected count', description: 'The plan records direct, transitive, and total affected file counts (with capped file lists) so the blast radius is known before the swap.', kind: 'detector' },
    { id: 'swap-dry-runner:risk', name: 'Risk', description: 'A risk score (direct + half-transitive + entry-file weight) classifies the swap as none/low/medium/high and lands in swap-plan.json and the log table.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCommand(planCommand);
  },
};

export default m;
