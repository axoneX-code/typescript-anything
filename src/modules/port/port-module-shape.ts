import type { Module, PortTransform } from '../../types.js';

/**
 * port-module-shape — detects the module shape of the source (ESM, CJS,
 * dual, or plain script), builds the named-export map, cross-checks it
 * against the recorded evidence units, and appends a marker block with the
 * shape verdict, the sync report, and interop guidance for consumers of the
 * other module system.
 */
const MARKER_ID = 'port-module-shape:shape';

const markBegin = (id: string): string => `// >>> typescript-anything: ${id} >>>`;
const markEnd = (id: string): string => `// <<< typescript-anything: ${id} <<<`;

function appendMarked(source: string, id: string, body: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}${markBegin(id)}\n${body.join('\n')}\n${markEnd(id)}\n`;
}

type Shape = 'esm' | 'cjs' | 'dual' | 'script';

function detectShape(source: string): Shape {
  const esm = /(?:^|\n)[ \t]*(?:import|export)[ \t{*]/.test(source) || /(?:^|\n)[ \t]*export\s+default\b/.test(source);
  const cjs = /\bmodule\.exports\b/.test(source)
    || /(?:^|\n)[ \t]*(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*require\s*\(/.test(source)
    || /\brequire\s*\(\s*['"]/.test(source);
  if (esm && cjs) return 'dual';
  if (esm) return 'esm';
  if (cjs) return 'cjs';
  return 'script';
}

/** Named-export map: ESM export clauses plus CJS module.exports keys and exports.name assignments. */
function exportMap(source: string): { names: string[]; hasDefault: boolean } {
  const names = new Set<string>();
  let hasDefault = false;
  for (const m of source.matchAll(/(?:^|\n)[ \t]*export\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      const clause = part.trim();
      if (!clause) continue;
      const asMatch = /^([\w$]+)\s+as\s+([\w$]+)$/.exec(clause);
      names.add(asMatch ? asMatch[2]! : clause);
    }
  }
  for (const m of source.matchAll(/(?:^|\n)[ \t]*export\s+(?:const|let|var|function|class|async\s+function)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1] ?? '');
  }
  hasDefault = /(?:^|\n)[ \t]*export\s+default\b/.test(source);
  // CJS: module.exports = { a, b: 2 } object keys (shorthand and key: value) …
  for (const m of source.matchAll(/\bmodule\.exports\s*=\s*\{([^}]*)\}/g)) {
    for (const part of (m[1] ?? '').split(',')) {
      const clause = part.trim();
      if (!clause) continue;
      const kv = /^([A-Za-z_$][\w$]*)\s*:/.exec(clause);
      const shorthand = /^([A-Za-z_$][\w$]*)$/.exec(clause);
      if (kv) names.add(kv[1]!);
      else if (shorthand) names.add(shorthand[1]!);
    }
  }
  // … and exports.name = ... assignments
  for (const m of source.matchAll(/(?:^|\n)[ \t]*exports\.([A-Za-z_$][\w$]*)\s*=/g)) {
    names.add(m[1] ?? '');
  }
  return { names: [...names], hasDefault };
}

function interopLines(shape: Shape, hasDefault: boolean, named: string[]): string[] {
  switch (shape) {
    case 'esm':
      return [
        `// interop: ESM shape — CJS consumers reach these named exports only when bundlers statically analyze them; keep export names literal, never computed`,
        hasDefault
          ? `// interop: export default present — CJS \`import x from\` binds it as .default via the interop wrapper; document which shape consumers should expect`
          : `// interop: no default export — \`import x from './mod'\` gets the namespace object; CJS callers needing a default must use the named map below`,
      ];
    case 'cjs':
      return [
        `// interop: CJS shape — ESM \`import x from './mod'\` binds module.exports as the default; named destructuring works only through the transpiled __esModule marker`,
        `// interop: pick ESM for the port and re-export the CJS surface via createRequire, or keep CJS and emit type-only imports`,
      ];
    case 'dual':
      return [
        `// interop: DUAL SHAPE — both module.exports and ESM export syntax detected (${named.length} named ESM export(s)); bundlers disagree on which wins`,
        `// interop: resolve before porting — keep one shape; the other surface must be re-exported explicitly (export { x } from './cjs-surface')`,
      ];
    default:
      return [
        `// interop: plain script — no module surface detected; the port may introduce exports freely without breaking either module system`,
      ];
  }
}

const transform: PortTransform = {
  id: MARKER_ID,
  name: 'Module shape normalizer',
  description:
    'Detects ESM/CJS/dual/script module shape, builds the named-export map, syncs it against recorded evidence units, and appends interop guidance for the other module system.',
  transform(source, evidence) {
    const shape = detectShape(source);
    const { names, hasDefault } = exportMap(source);
    const units = new Set<string>();
    for (const c of evidence.cases) {
      if (typeof c.unit === 'string' && c.unit) units.add(c.unit);
    }
    const unrecorded = names.filter((n) => !units.has(n));
    const staleUnits = [...units].filter((u) => !names.includes(u) && u !== 'default');
    const out: string[] = [
      `/** module shape — ${shape.toUpperCase()} (${names.length} named export(s)${hasDefault ? ' + default' : ''}, ${units.size} recorded unit(s)) */`,
      `// shape detect: ${shape === 'dual' ? 'both module.exports and ESM export syntax present' : shape === 'script' ? 'no import/export and no module.exports/require' : shape === 'esm' ? 'ESM import/export syntax only' : 'CJS module.exports/require only'}`,
      `// named map: ${names.length ? names.join(', ') : '(none)'}${hasDefault ? ' | default' : ''}`,
    ];
    if (units.size === 0) {
      out.push(`// exports sync: no recorded evidence — every export is unverified; run \`ta record\` to sync the export map against real calls`);
    } else {
      out.push(`// exports sync: ${names.length - unrecorded.length}/${names.length} named export(s) have recorded evidence`);
      if (unrecorded.length) out.push(`// exports sync: never recorded — ${unrecorded.join(', ')} (untested surface; port them last or drop them)`);
      if (staleUnits.length) out.push(`// exports sync: recorded but no longer exported — ${staleUnits.slice(0, 10).join(', ')}${staleUnits.length > 10 ? ' …' : ''} (stale evidence or internal unit)`);
    }
    out.push(...interopLines(shape, hasDefault, names));
    return appendMarked(source, MARKER_ID, out);
  },
};

const m: Module = {
  id: 'port-module-shape',
  name: 'Module Shape',
  category: 'port',
  description: 'Normalizes module shape for the port: ESM/CJS/dual/script detection, the named-export map synced against recorded evidence units, and per-shape interop guidance for consumers on the other module system.',
  keywords: ['module', 'esm', 'cjs', 'interop', 'exports', 'shape'],
  features: [
    { id: 'port-module-shape:shape-detect', name: 'Shape detect', description: 'Classifies the source as esm, cjs, dual (both surfaces present), or script using import/export, module.exports, and require patterns; dual shapes are called out as bundler-disputed.', kind: 'detector' },
    { id: 'port-module-shape:exports-sync', name: 'Exports sync', description: 'Cross-checks the detected named-export map against recorded evidence units: never-recorded exports (untested surface) and recorded-but-unexported units (stale evidence) are listed explicitly.', kind: 'check' },
    { id: 'port-module-shape:named-map', name: 'Named map', description: 'Builds the full named-export map from export {...} clauses (as-renames resolved), export const/let/var/function/class declarations, CJS module.exports object keys, and exports.name assignments.', kind: 'transform' },
    { id: 'port-module-shape:interop', name: 'Interop guidance', description: 'Emits per-shape interop guidance: ESM→CJS static-analysis constraints, CJS→ESM default-binding rules, dual-shape resolution steps, and script-shape freedom.', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerPortTransform(transform);
  },
};

export default m;
