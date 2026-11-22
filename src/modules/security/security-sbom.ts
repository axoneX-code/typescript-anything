import { randomUUID } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { CommandSpec, CliContext, Module } from '../../types.js';

/**
 * security-sbom — `ta sbom` emits .ta/sbom.cdx.json, a CycloneDX-lite
 * bill of materials: one application component (name + version read from
 * package.json) and one dependency ref per runtime dependency. When the
 * project declares no runtime dependencies the empty array is documented
 * explicitly rather than silently omitted.
 */

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const sbomCommand: CommandSpec = {
  name: 'sbom',
  summary: 'Emit a CycloneDX-lite SBOM (.ta/sbom.cdx.json) built from package.json runtime dependencies.',
  usage: 'ta sbom',
  description: 'Reads name/version and runtime dependencies from package.json and writes a CycloneDX 1.5-lite document with an application component and dependency refs.',
  run: async (_args, ctx: CliContext): Promise<number> => {
    const pkgPath = path.join(ctx.config.root, 'package.json');
    let pkg: Record<string, unknown>;
    try {
      pkg = JSON.parse(await fsp.readFile(pkgPath, 'utf8')) as Record<string, unknown>;
    } catch {
      ctx.log.error(`no readable package.json at ${pkgPath} — cannot emit an SBOM`);
      return 2;
    }
    // version-read: prefer the declared version; fall back to a documented placeholder.
    const name = typeof pkg.name === 'string' && pkg.name ? pkg.name : 'unnamed-app';
    const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
    // dep-refs: runtime dependencies only — devDependencies are excluded by design.
    const deps = isPlainRecord(pkg.dependencies) ? pkg.dependencies : {};
    const depRefs = Object.entries(deps).map(([depName, range]) => ({ ref: `pkg:npm/${depName}@${String(range)}` }));
    // component-list: the application itself is the single first-party component.
    const components = [
      { type: 'application', 'bom-ref': `pkg:npm/${name}@${version}`, name, version },
    ];
    const doc = {
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      serialNumber: `urn:uuid:${randomUUID()}`,
      version: 1,
      components,
      dependencies: depRefs,
      ta: {
        generatedAt: new Date().toISOString(),
        note: depRefs.length === 0
          ? 'empty dependencies documented: package.json declares no runtime dependencies, so dependencies is emitted as [] on purpose (devDependencies intentionally excluded)'
          : 'runtime dependencies only; devDependencies and the lockfile transitive closure are intentionally excluded',
      },
    };
    const outPath = path.join(ctx.config.artifactsDir, 'sbom.cdx.json');
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, JSON.stringify(doc, null, 2) + '\n', 'utf8'); // cdx-emit
    ctx.log.table([{ component: name, version, type: 'application' }]);
    for (const ref of depRefs) ctx.log.info(`sbom: dependency ${ref.ref}`);
    ctx.log.info(`sbom: wrote ${outPath} — CycloneDX ${doc.specVersion}-lite, 1 application component, ${depRefs.length} dependency refs`);
    if (depRefs.length === 0) ctx.log.warn('sbom: empty dependencies documented — package.json declares no runtime deps (devDependencies excluded by design)');
    return 0;
  },
};

const m: Module = {
  id: 'security-sbom',
  name: 'CycloneDX-lite SBOM',
  category: 'security',
  description: 'Emits a CycloneDX-lite SBOM (ta sbom) with the application component and runtime dependency refs from package.json; empty dependency lists are documented, never silently dropped.',
  keywords: ['sbom', 'cyclonedx', 'supply-chain', 'security', 'bom'],
  features: [
    { id: 'security-sbom:cdx-emit', name: 'CDX emit', description: 'Writes .ta/sbom.cdx.json with bomFormat CycloneDX, specVersion 1.5, a UUID serial, and a generatedAt note.', kind: 'command' },
    { id: 'security-sbom:component-list', name: 'Component list', description: 'Emits one application component carrying the package name as bom-ref.', kind: 'command' },
    { id: 'security-sbom:dep-refs', name: 'Dependency refs', description: 'Emits one pkg:npm dependency ref per runtime dependency; devDependencies are excluded by design.', kind: 'command' },
    { id: 'security-sbom:version-read', name: 'Version read', description: 'Reads name and version from package.json with an explicit placeholder fallback when absent.', kind: 'utility' },
  ],
  register(ctx) {
    ctx.registerCommand(sbomCommand);
  },
};

export default m;
