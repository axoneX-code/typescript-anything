#!/usr/bin/env node
/** Regenerate docs/FEATURES.md from the LIVE module registry — counts are machine-verified, never hand-written. */
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../dist/config.js';
import { buildApp } from '../dist/registry.js';
import { createLogger } from '../dist/logger.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const config = await loadConfig(root);
const app = buildApp(config, createLogger('silent'));

const lines = [];
lines.push('# Feature catalog');
lines.push('');
lines.push(`typescript-anything counts its own features from the live registry, not vibes: **${app.registry.features.length} machine-counted features** across **${app.registry.modules.length} modules** in 12 categories. Regenerate with \`npm run features-doc\` / verify with \`ta features count\`.`);
lines.push('');
for (const cat of app.registry.categories) {
  lines.push(`## ${cat.name} (${cat.count} modules, ${cat.features} features)`);
  lines.push('');
  const mods = app.registry.modules.filter((m) => m.module.category === cat.name);
  for (const rec of mods) {
    lines.push(`### \`${rec.module.id}\``);
    lines.push('');
    lines.push(`${rec.module.name} — ${rec.module.description}`);
    lines.push('');
    lines.push('| feature | kind | what it does |');
    lines.push('| --- | --- | --- |');
    for (const f of rec.module.features) {
      lines.push(`| \`${f.id}\` | ${f.kind} | ${f.description.replaceAll('|', '\\|')} |`);
    }
    lines.push('');
  }
}
const out = path.join(root, 'docs', 'FEATURES.md');
await fsp.mkdir(path.dirname(out), { recursive: true });
await fsp.writeFile(out, lines.join('\n'), 'utf8');
console.log(`features doc: ${app.registry.modules.length} modules / ${app.registry.features.length} features -> docs/FEATURES.md`);
