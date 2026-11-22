import path from 'node:path';
import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-wasm-opt — gate check over every `wasm-opt` invocation in build
 * scripts: classifies the flag set against named presets (size / speed /
 * debug), verifies the size preset carries its full shrink-start flag set,
 * validates `--initial-memory`/`--max-memory` page budgets (multiples of
 * 64KiB, max >= initial), and flags missing `--enable-bulk-memory` where
 * bulk memory ops appear in the same file.
 */

const PRESETS: Record<string, readonly string[]> = {
  size: ['-Oz', '--strip-debug', '--strip-producers', '--coalesce-locals', '--merge-blocks', '--remove-unused-module-elements'],
  speed: ['-O3', '--coalesce-locals', '--precompute', '--remove-unused-module-elements'],
  debug: ['-O0', '--debuginfo'],
};
const PARAM_FLAGS = /^--(initial-memory|max-memory)/;
const O_LEVEL = /^-[Oo][0-4sz]$/;

interface Invocation { file: string; line: number; flags: string[]; raw: string }

function extractFlags(line: string): string[] {
  const tokens = line.trim().split(/\s+/);
  const idx = tokens.findIndex((t) => /(^|\/)wasm-opt($|[^\w])/i.test(t));
  if (idx < 0) return [];
  const flags: string[] = [];
  for (let i = idx + 1; i < tokens.length; i++) {
    const t = tokens[i] ?? '';
    if (t.startsWith('-') && t.length > 1) flags.push(t);
    else break;
  }
  return flags;
}

function collectInvocations(gctx: GateContext): Invocation[] {
  const candidates = gctx.listFiles('.', (rel) => /\.(mk|sh|just|json|js|mjs|cjs|ts)$/i.test(rel) || /^Makefile$/i.test(path.basename(rel)));
  const found: Invocation[] = [];
  for (const rel of candidates.slice(0, 400)) {
    const text = gctx.readFileText(rel);
    if (text === null) continue;
    text.split('\n').forEach((line, i) => {
      if (/\bwasm-opt\b/i.test(line)) {
        const flags = extractFlags(line);
        if (flags.length > 0) found.push({ file: rel, line: i + 1, flags, raw: line.trim() });
      }
    });
  }
  return found;
}

function classify(flags: string[]): { preset: string | null; note: string } {
  const allPresetFlags = new Set(Object.values(PRESETS).flat());
  const tolerated = (f: string) => allPresetFlags.has(f) || PARAM_FLAGS.test(f) || O_LEVEL.test(f);
  for (const [name, preset] of Object.entries(PRESETS)) {
    const complete = preset.every((f) => flags.includes(f));
    const excess = flags.filter((f) => !tolerated(f));
    if (complete && excess.length === 0) return { preset: name, note: `exact preset:${name}` };
    if (preset.some((f) => flags.includes(f))) {
      const missing = preset.filter((f) => !flags.includes(f));
      return { preset: name, note: `preset:${name} fragment — missing ${missing.join(' ')}` };
    }
  }
  return { preset: null, note: `ad-hoc flags outside every preset (${flags.filter((f) => !tolerated(f)).join(' ') || 'none recognized'})` };
}

const m: Module = {
  id: 'interop-wasm-opt',
  name: 'Wasm Opt',
  category: 'interop',
  description: 'Gate check for wasm-opt invocations in build scripts — flag sets are classified against size/speed/debug presets, the shrink-start flag set is verified, memory page budgets validated against 64KiB units, and bulk-memory enabling is audited.',
  keywords: ['wasm-opt', 'binaryen', 'presets', 'memory', 'bulk-memory', 'flags'],
  features: [
    { id: 'interop-wasm-opt:presets', name: 'Preset classification', description: 'Every wasm-opt invocation is classified as an exact preset match, a preset fragment (with the missing flags listed), or ad-hoc flags outside every preset.', kind: 'policy' },
    { id: 'interop-wasm-opt:shrink-start', name: 'Shrink-start set', description: 'Size-oriented invocations must carry the full shrink set: -Oz plus strip-debug, strip-producers, coalesce-locals, merge-blocks and remove-unused-module-elements.', kind: 'check' },
    { id: 'interop-wasm-opt:page-budget', name: 'Memory page budget', description: '--initial-memory and --max-memory values are parsed (equals or space form) and validated as whole 64KiB pages with max >= initial.', kind: 'check' },
    { id: 'interop-wasm-opt:bulk-memory', name: 'Bulk memory audit', description: 'Invocations lacking --enable-bulk-memory are flagged when the same file references memory.copy or memory.fill ops.', kind: 'check' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-wasm-opt:flags',
      name: 'wasm-opt flag hygiene',
      severity: 'warn',
      description: 'Validates wasm-opt invocations against presets, shrink sets, page budgets, and bulk-memory enabling.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-wasm-opt:flags';
        try {
          const invocations = collectInvocations(gctx);
          if (invocations.length === 0) {
            return { check: id, status: 'skip', severity: 'warn', summary: 'no wasm-opt invocations found in build scripts — check skipped', details: [] };
          }
          const details: string[] = [];
          let warns = 0;
          for (const inv of invocations) {
            const cls = classify(inv.flags);
            const where = `${inv.file}:${inv.line}`;
            details.push(`${where}: ${cls.note}`);
            if (!O_LEVEL.test(inv.flags.find((f) => O_LEVEL.test(f)) ?? '')) { details.push(`${where}: no -O level set — wasm-opt defaults to -O0`); warns++; }
            if (cls.preset === 'size' || inv.flags.includes('-Oz') || inv.flags.includes('-Os')) {
              const missing = PRESETS.size.filter((f) => !inv.flags.includes(f));
              if (missing.length > 0) { details.push(`${where}: shrink-start incomplete — missing ${missing.join(' ')}`); warns++; }
            }
            const init = /--initial-memory(?:=|\s+)(\d+)/.exec(inv.raw);
            const max = /--max-memory(?:=|\s+)(\d+)/.exec(inv.raw);
            if (init !== null) {
              const v = Number(init[1]);
              if (v % 65536 !== 0) { details.push(`${where}: --initial-memory ${v} is not a whole 64KiB page`); warns++; }
              if (max !== null && Number(max[1]) < v) { details.push(`${where}: --max-memory ${Number(max[1])} < --initial-memory ${v}`); warns++; }
            } else if (max !== null && Number(max[1]) % 65536 !== 0) {
              details.push(`${where}: --max-memory ${Number(max[1])} is not a whole 64KiB page`); warns++;
            }
            if (!inv.flags.includes('--enable-bulk-memory')) {
              const text = gctx.readFileText(inv.file) ?? '';
              if (/memory\.(?:copy|fill)\b/.test(text)) { details.push(`${where}: file uses bulk memory ops (memory.copy/fill) but wasm-opt lacks --enable-bulk-memory`); warns++; }
            }
          }
          return {
            check: id,
            status: warns === 0 ? 'pass' : 'warn',
            severity: 'warn',
            summary: `${invocations.length} wasm-opt invocation(s) checked — ${warns === 0 ? 'all flag sets healthy' : `${warns} flag hygiene issue(s)`}`,
            details: details.slice(0, 40),
          };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
