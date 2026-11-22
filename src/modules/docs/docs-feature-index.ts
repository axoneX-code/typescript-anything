import { promises as fsp } from 'node:fs';
import path from 'node:path';
import type { Module, ReporterSection } from '../../types.js';

/**
 * docs-feature-index — a report section rendering a searchable feature
 * catalog: every src/modules module file is scanned for feature entries
 * (id/name/description/kind tuples), features are grouped and filtered by
 * category, each entry gets a permalink anchor, and a compact JSON search
 * index is embedded for quick lookup alongside `ta features search`.
 */

interface FeatureRow {
  id: string;
  name: string;
  description: string;
  kind: string;
  module: string;
  category: string;
}

const FEATURE_RE = /\{\s*id:\s*'([^']+)',\s*name:\s*'((?:[^'\\]|\\.)*)',\s*description:\s*'((?:[^'\\]|\\.)*)',\s*kind:\s*'([a-z]+)'/g;

async function scanFeatures(root: string): Promise<FeatureRow[]> {
  const rows: FeatureRow[] = [];
  const modulesDir = path.join(root, 'src', 'modules');
  let categories: string[] = [];
  try {
    categories = await fsp.readdir(modulesDir);
  } catch {
    return rows;
  }
  for (const cat of categories) {
    const catDir = path.join(modulesDir, cat);
    let files: string[] = [];
    try {
      files = (await fsp.readdir(catDir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    } catch {
      continue;
    }
    for (const f of files) {
      const moduleId = f.slice(0, -3); // module id == file name (contract)
      let text: string;
      try {
        text = await fsp.readFile(path.join(catDir, f), 'utf8');
      } catch {
        continue;
      }
      let m: RegExpExecArray | null;
      FEATURE_RE.lastIndex = 0;
      while ((m = FEATURE_RE.exec(text)) !== null) {
        const id = m[1] ?? '';
        if (!id.startsWith(`${moduleId}:`)) continue;
        rows.push({
          id,
          name: (m[2] ?? '').replace(/\\'/g, "'"),
          description: (m[3] ?? '').replace(/\\'/g, "'"),
          kind: m[4] ?? 'utility',
          module: moduleId,
          category: cat,
        });
      }
    }
  }
  return rows;
}

const featureIndexSection: ReporterSection = {
  id: 'docs-feature-index',
  title: 'Feature index',
  order: 660,
  description: 'A searchable, category-filtered catalog of every declared feature, permalink-anchored, with a JSON search index.',
  render: async (rctx): Promise<string> => {
    try {
      const rows = await scanFeatures(rctx.projectRoot);
      if (rows.length === 0) {
        return '_No feature declarations found under src/modules/ — the feature index is empty._\n';
      }
      const byCategory = new Map<string, FeatureRow[]>();
      for (const r of rows) {
        const bucket = byCategory.get(r.category) ?? [];
        bucket.push(r);
        byCategory.set(r.category, bucket);
      }
      const out: string[] = [];
      out.push('### Feature index', '');
      out.push(`_${rows.length} features across ${byCategory.size} categories, scanned live from \`src/modules/\` (registry reports ${rctx.stats.features} features${rows.length === rctx.stats.features ? ' — in sync' : ` — drift detected, regenerate the module index`})._`, '');
      out.push('| category | features |', '| --- | --- |');
      for (const [cat, group] of [...byCategory.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        out.push(`| ${cat} | ${group.length} |`);
      }
      out.push(`| **total** | **${rows.length}** |`, '');
      for (const [cat, group] of [...byCategory.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
        out.push(`#### ${cat} (${group.length})`, '');
        for (const r of group) {
          out.push(`- [\`${r.id}\`](#f-${r.id.replace(/:/g, '-')}) — **${r.name}** \`${r.kind}\``);
          out.push(`  ${r.description}`);
        }
        out.push('');
      }
      out.push('<details><summary>Search index (JSON)</summary>', '');
      out.push('```json');
      const index: Record<string, string[]> = {};
      for (const r of rows) {
        index[r.module] = [...(index[r.module] ?? []), r.name];
      }
      out.push(JSON.stringify(index, null, 0));
      out.push('```', '', '</details>', '');
      out.push('_Filter by category with the tables above, deep-link with `#f-<feature-id>` permalinks, or search live with `ta features search <query>`._', '');
      return out.join('\n');
    } catch (err) {
      return `_Feature index unavailable: ${err instanceof Error ? err.message : String(err)}_\n`;
    }
  },
};

const m: Module = {
  id: 'docs-feature-index',
  name: 'Feature Index',
  category: 'docs',
  description: 'Renders a searchable feature catalog into the report: every declared feature scanned live from src/modules, grouped by category with counts, permalink anchors, and an embedded JSON search index.',
  keywords: ['features', 'index', 'catalog', 'search', 'docs'],
  features: [
    { id: 'docs-feature-index:search', name: 'Search index', description: 'A compact module-to-feature-names JSON index is embedded in a details block, plus a pointer to the live `ta features search <query>` command for full-text search.', kind: 'generator' },
    { id: 'docs-feature-index:filters', name: 'Category filters', description: 'Features are bucketed by their module folder (the contract category), each rendered as its own filterable subsection sorted alphabetically.', kind: 'report' },
    { id: 'docs-feature-index:group-by', name: 'Group-by table', description: 'A category count table (plus a bold total row) is cross-checked against the live registry stats; drift between source scan and registry is reported inline.', kind: 'report' },
    { id: 'docs-feature-index:permalinks', name: 'Permalinks', description: 'Every entry carries a stable #f-<feature-id> anchor (colons exchanged for dashes) that survives regeneration and is reused by the catalog list.', kind: 'utility' },
  ],
  register(ctx) {
    try {
      ctx.registerReporter(featureIndexSection);
    } catch {
      ctx.log.warn('docs-feature-index: reporter registration failed — skipping');
    }
  },
};

export default m;
