import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, DiffOptions, Module } from '../../types.js';

/**
 * `ta profiles` — preset tolerance profiles for `ta diff`.
 *
 * Lists the four presets (exact / float / loose / perf) with the exact
 * DiffOptions each one toggles, prints the currently active configuration,
 * and writes the full definitions to .ta/profiles.json so pipelines can
 * consume them. No corpus: this module is pure documentation-as-command.
 *
 * Note: these presets describe config values — set them in ta.config.json
 * (`ta diff --profile` overrides are not visible to plugin rules).
 */

interface Profile {
  id: string;
  label: string;
  diff: Pick<DiffOptions, 'floatRelEps' | 'nanEquals' | 'minusZeroStrict' | 'unicodeNormalization' | 'ignoreKeyOrder' | 'setOrderInsensitive'>;
  notes: string[];
}

const PROFILES: Profile[] = [
  {
    id: 'exact',
    label: 'Exact — byte-level semantics',
    diff: {
      floatRelEps: 0,
      nanEquals: false,
      minusZeroStrict: true,
      unicodeNormalization: 'none',
      ignoreKeyOrder: false,
      setOrderInsensitive: false,
    },
    notes: [
      'every tolerance module declines: float 1e-6 rule goes dormant (floatRelEps = 0)',
      'NaN !== NaN, -0 !== +0 (Object.is), key order and collection order all flag',
      'no unicode normalization at all — byte-exact strings',
    ],
  },
  {
    id: 'float',
    label: 'Float — core default',
    diff: {
      floatRelEps: 1e-9,
      nanEquals: true,
      minusZeroStrict: false,
      unicodeNormalization: 'NFC',
      ignoreKeyOrder: true,
      setOrderInsensitive: true,
    },
    notes: [
      'IEEE float noise tolerated at 1e-9 relative (~4.5e6 ULPs)',
      'NaN equals NaN; -0 equals +0 with an annotation from diff-nan-classes',
      'NFC normalization; collection and key order ignored',
    ],
  },
  {
    id: 'loose',
    label: 'Loose — module tolerance horizon',
    diff: {
      floatRelEps: 1e-6,
      nanEquals: true,
      minusZeroStrict: false,
      unicodeNormalization: 'NFC',
      ignoreKeyOrder: true,
      setOrderInsensitive: true,
    },
    notes: [
      'float tolerance widened to the diff-float-tolerance module horizon (1e-6 ≈ 4.5e9 ULPs)',
      'diff-unicode-normalize additionally accepts any of NFC/NFD/NFKC/NFKD equivalence',
      'zero-width-only string differences tolerated by diff-string-invisible',
    ],
  },
  {
    id: 'perf',
    label: 'Perf — fastest honest comparison',
    diff: {
      floatRelEps: 1e-9,
      nanEquals: true,
      minusZeroStrict: false,
      unicodeNormalization: 'none',
      ignoreKeyOrder: true,
      setOrderInsensitive: true,
    },
    notes: [
      'unicode normalization skipped entirely — cheapest string path',
      'order-insensitive collections and key order keep the fast structural paths',
      'pair with gate.typecheck=false and gate.tests=false to skip type-level work (perf-skip-types)',
    ],
  },
];

const m: Module = {
  id: 'diff-tolerance-profiles',
  name: 'Tolerance Profiles',
  category: 'diff',
  description: 'ta profiles: lists the exact/float/loose/perf diff tolerance presets with every option each one toggles.',
  keywords: ['profiles', 'tolerance', 'preset', 'exact', 'loose', 'perf'],
  features: [
    { id: 'diff-tolerance-profiles:profile-list', name: 'Profile list', description: 'Renders every preset with its full DiffOptions toggles and design notes, and writes them to .ta/profiles.json.', kind: 'command' },
    { id: 'diff-tolerance-profiles:exact-strict', name: 'Exact preset', description: 'Documents the byte-exact profile: zero epsilon, NaN and -0 flagged, key/collection order strict, no normalization.', kind: 'command' },
    { id: 'diff-tolerance-profiles:loose-1e-6', name: 'Loose preset (1e-6)', description: 'Documents the loose profile: 1e-6 relative epsilon plus all-four-forms unicode fallback and zero-width tolerance.', kind: 'command' },
    { id: 'diff-tolerance-profiles:perf-skip-types', name: 'Perf preset (skip types)', description: 'Documents the perf profile: normalization off and guidance to disable gate typecheck/tests for the fastest honest run.', kind: 'command' },
  ],
  register(ctx) {
    const cmd: CommandSpec = {
      name: 'profiles',
      summary: 'List diff tolerance profiles (exact/float/loose/perf) and what each one toggles.',
      usage: 'ta profiles [--json]',
      run: async (args, ctx2) => {
        const current = ctx2.config.diff;
        const rows = PROFILES.map((p) => ({
          profile: p.id,
          floatRelEps: String(p.diff.floatRelEps),
          nanEquals: String(p.diff.nanEquals),
          minusZeroStrict: String(p.diff.minusZeroStrict),
          unicode: p.diff.unicodeNormalization,
          keyOrder: p.diff.ignoreKeyOrder ? 'ignored' : 'strict',
          collections: p.diff.setOrderInsensitive ? 'insensitive' : 'strict',
          notes: p.notes.join('; '),
        }));
        ctx2.log.table(rows);
        ctx2.log.table([
          { profile: 'ACTIVE (config)', floatRelEps: String(current.floatRelEps), nanEquals: String(current.nanEquals), minusZeroStrict: String(current.minusZeroStrict), unicode: current.unicodeNormalization, keyOrder: current.ignoreKeyOrder ? 'ignored' : 'strict', collections: current.setOrderInsensitive ? 'insensitive' : 'strict', notes: `profile=${current.profile}` },
        ]);
        const out = path.join(ctx2.config.artifactsDir, 'profiles.json');
        await fsp.mkdir(path.dirname(out), { recursive: true });
        await fsp.writeFile(
          out,
          JSON.stringify(
            { generatedAt: new Date().toISOString(), active: { ...current }, profiles: PROFILES },
            null,
            2,
          ) + '\n',
          'utf8',
        );
        if (args.flags.json === true) {
          process.stdout.write(JSON.stringify({ active: { ...current }, profiles: PROFILES }, null, 2) + '\n');
        }
        ctx2.log.info(`active profile: ${current.profile} (floatRelEps=${current.floatRelEps}) — presets written to ${out}`);
        return 0;
      },
    };
    ctx.registerCommand(cmd);
  },
};

export default m;
