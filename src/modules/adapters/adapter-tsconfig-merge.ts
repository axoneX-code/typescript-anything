import path from 'node:path';
import { promises as fsp } from 'node:fs';
import { atomicWrite, isPlainObject, readJson } from '../../util.js';
import type { CommandSpec, Module } from '../../types.js';

/** Recommended strict NodeNext compilerOptions fragment (NodeNext ESM default). */
const RECOMMENDED: Readonly<Record<string, unknown>> = {
  target: 'ES2022',
  module: 'NodeNext',
  moduleResolution: 'NodeNext',
  lib: ['ES2022'],
  strict: true,
  alwaysStrict: true,
  noImplicitOverride: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  useUnknownInCatchVariables: true,
  noFallthroughCasesInSwitch: true,
  esModuleInterop: true,
  forceConsistentCasingInFileNames: true,
  skipLibCheck: true,
};

const emitTsconfig: CommandSpec = {
  name: 'emit-tsconfig',
  summary: 'Write (or merge-safe refill) tsconfig.ta.json with strict NodeNext recommended settings.',
  description:
    'Emits a tsconfig.ta.json fragment carrying the strict NodeNext compilerOptions family. Without --force it refuses when tsconfig.ta.json or tsconfig.json already exists; with --force it merges only the compilerOptions keys missing from the existing tsconfig.json, preserving every user-set value verbatim.',
  usage: 'ta emit-tsconfig [--force]',
  run: async (args, ctx) => {
    const force = args.flags.force === true || args.flags.force === 'true';
    const root = ctx.config.root;
    const fragRel = 'tsconfig.ta.json';
    const fragAbs = path.join(root, fragRel);
    const mainAbs = path.join(root, 'tsconfig.json');

    let fragExists = false;
    try { await fsp.access(fragAbs); fragExists = true; } catch { /* fragment absent */ }
    let mainExists = false;
    try { await fsp.access(mainAbs); mainExists = true; } catch { /* main tsconfig absent */ }

    if ((fragExists || mainExists) && !force) {
      if (fragExists) {
        ctx.log.error(`${fragRel} already exists — pass --force to overwrite the fragment`);
      } else {
        ctx.log.error('tsconfig.json exists — pass --force to emit a merge-safe fragment (only missing compilerOptions keys are filled)');
      }
      return 2;
    }

    let compilerOptions: Record<string, unknown> = { ...RECOMMENDED };
    let filled = 0;
    if (mainExists) {
      const main = await readJson(mainAbs);
      const existing =
        main && isPlainObject(main.compilerOptions) ? (main.compilerOptions as Record<string, unknown>) : null;
      if (existing === null) {
        ctx.log.warn('tsconfig.json exists but has no readable compilerOptions — emitting the full recommended fragment');
      } else {
        compilerOptions = { ...existing };
        for (const [key, value] of Object.entries(RECOMMENDED)) {
          if (!(key in existing)) {
            compilerOptions[key] = value;
            filled++;
          }
        }
      }
    }
    await atomicWrite(fragAbs, JSON.stringify({ compilerOptions }, null, 2) + '\n');
    ctx.log.info(
      `wrote ${fragRel}${mainExists ? ` (merge-safe: ${filled} missing key(s) filled, existing keys preserved)` : ' (strict NodeNext recommended defaults)'}`,
    );
    return 0;
  },
};

const m: Module = {
  id: 'adapter-tsconfig-merge',
  name: 'TSConfig Merge Adapter',
  category: 'adapters',
  description: 'Emits a strict NodeNext tsconfig.ta.json fragment, merging only missing compilerOptions keys when a tsconfig.json already exists.',
  keywords: ['tsconfig', 'compileroptions', 'nodenext', 'strict', 'merge'],
  features: [
    { id: 'adapter-tsconfig-merge:strict-emit', name: 'Strict emit', description: 'The fragment carries the strict family: strict, alwaysStrict, noImplicitOverride, noUncheckedIndexedAccess, exactOptionalPropertyTypes, useUnknownInCatchVariables, noFallthroughCasesInSwitch.', kind: 'command' },
    { id: 'adapter-tsconfig-merge:nodenext-default', name: 'NodeNext default', description: 'module and moduleResolution default to NodeNext with target/lib ES2022 — the setting that matches NodeNext ESM packages.', kind: 'command' },
    { id: 'adapter-tsconfig-merge:merge-safe', name: 'Merge safe', description: 'With --force and an existing tsconfig.json, existing compilerOptions keys are copied verbatim and only missing keys are filled from the recommended set; unknown user keys survive too.', kind: 'command' },
    { id: 'adapter-tsconfig-merge:force-guard', name: 'Force guard', description: 'Refuses to write when tsconfig.ta.json exists, and refuses to emit alongside an existing tsconfig.json, unless --force is passed (exit code 2).', kind: 'command' },
  ],
  register(ctx) {
    ctx.registerCommand(emitTsconfig);
  },
};

export default m;
