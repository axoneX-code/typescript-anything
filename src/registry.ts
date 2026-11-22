import { CATEGORIES } from './types.js';
import type {
  App, Category, Codec, CommandSpec, DiffRule, ExtensionStore, Feature,
  GateCheck, Logger, Module, ModuleContext, ModuleRecordView, RegistryView,
  ReporterSection, ResolvedConfig, Analyzer, Corpus, PortTransform, RuntimeAdapter, FeatureView,
} from './types.js';
import { MODULES } from './modules/index.js';
import { createEventBus } from './bus.js';
import { createSerializer } from './codecs-core.js';

const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FEATURE_MIN = 1;
const FEATURE_MAX = 12;

function createStore(): ExtensionStore {
  const map = new Map<string, unknown>();
  return {
    get: <T>(key: string) => map.get(key) as T | undefined,
    set: (key: string, value: unknown) => { map.set(key, value); },
    has: (key: string) => map.has(key),
  };
}

/**
 * Build a fully wired App: validate every module, run every register(),
 * collect all plugin extension points, and assemble the serializer.
 * Registry issues are surfaced through `app.registry.issues` (doctor fails on them).
 */
export function buildApp(config: ResolvedConfig, log: Logger): App {
  const bus = createEventBus();
  const issues: string[] = [];
  const store = createStore();

  const plugins = {
    codecs: [] as Codec[],
    checks: [] as GateCheck[],
    corpora: [] as Corpus[],
    diffRules: [] as DiffRule[],
    reporters: [] as ReporterSection[],
    portTransforms: [] as PortTransform[],
    runtimes: [] as RuntimeAdapter[],
    commands: [] as CommandSpec[],
    analyzers: [] as Analyzer[],
  };

  // ---- validation ---------------------------------------------------------
  const seenModuleIds = new Set<string>();
  const seenFeatureIds = new Set<string>();
  const records: ModuleRecordView[] = [];
  const featureViews: FeatureView[] = [];

  const ordered = [...MODULES].sort((x, y) => {
    const ci = CATEGORIES.indexOf(x.category) - CATEGORIES.indexOf(y.category);
    return ci !== 0 ? ci : x.id.localeCompare(y.id);
  });

  for (const mod of ordered) {
    const file = `src/modules/${mod.category}/${mod.id}.ts`;
    let ok = true;
    if (!ID_RE.test(mod.id ?? '')) { issues.push(`${file}: module id '${mod.id}' is not kebab-case`); ok = false; }
    if (seenModuleIds.has(mod.id)) { issues.push(`duplicate module id '${mod.id}'`); ok = false; }
    seenModuleIds.add(mod.id);
    if (!(CATEGORIES as readonly string[]).includes(mod.category)) { issues.push(`${file}: unknown category '${String((mod as Module).category)}'`); ok = false; }
    const features = (mod.features ?? []) as readonly Feature[];
    if (features.length < FEATURE_MIN) { issues.push(`${file}: declares no features`); ok = false; }
    if (features.length > FEATURE_MAX) { issues.push(`${file}: declares ${features.length} features (max ${FEATURE_MAX})`); ok = false; }
    for (const f of features) {
      if (!f || typeof f.id !== 'string' || !f.id.startsWith(mod.id + ':')) {
        issues.push(`${file}: feature id '${f?.id}' must be prefixed '<moduleId>:'`);
        ok = false;
      }
      if (seenFeatureIds.has(f.id)) { issues.push(`duplicate feature id '${f.id}'`); ok = false; }
      seenFeatureIds.add(f.id);
      featureViews.push({ feature: f, moduleId: mod.id, moduleName: mod.name, category: mod.category });
    }
    records.push({ module: mod, file, featureCount: features.length });
    if (!ok) continue;

    // ---- register --------------------------------------------------------
    const ctx: ModuleContext = {
      moduleId: mod.id,
      log,
      config,
      on: (event, handler) => { void bus.on(event, handler); },
      registerCodec: (codec) => pushUnique(plugins.codecs, codec, 'codec', mod.id, issues),
      registerCheck: (check) => pushUnique(plugins.checks, check, 'check', mod.id, issues),
      registerCorpus: (corpus) => pushUnique(plugins.corpora, corpus, 'corpus', mod.id, issues),
      registerDiffRule: (rule) => pushUnique(plugins.diffRules, rule, 'diff rule', mod.id, issues),
      registerReporter: (section) => pushUnique(plugins.reporters, section, 'reporter', mod.id, issues),
      registerPortTransform: (transform) => pushUnique(plugins.portTransforms, transform, 'port transform', mod.id, issues),
      registerRuntime: (adapter) => pushUnique(plugins.runtimes, adapter, 'runtime', mod.id, issues),
      registerCommand: (command) => pushUnique(plugins.commands, command, 'command', mod.id, issues),
      registerAnalyzer: (analyzer) => pushUnique(plugins.analyzers, analyzer, 'analyzer', mod.id, issues),
      store,
    };
    try {
      mod.register(ctx);
    } catch (err) {
      issues.push(`${file}: register() threw: ${String(err)}`);
    }
  }

  const categories = CATEGORIES.map((name: Category) => {
    const mods = records.filter((r) => r.module.category === name);
    return {
      name,
      count: mods.length,
      features: mods.reduce((acc, r) => acc + r.featureCount, 0),
    };
  });

  const registry: RegistryView = {
    modules: records,
    features: featureViews,
    categories,
    moduleById: (id) => records.find((r) => r.module.id === id),
    featureById: (id) => featureViews.find((f) => f.feature.id === id),
    featuresByCategory: (category) => featureViews.filter((f) => f.category === category),
    search: (query) => {
      const q = query.toLowerCase();
      return featureViews.filter((f) =>
        f.feature.id.toLowerCase().includes(q) ||
        f.feature.name.toLowerCase().includes(q) ||
        f.feature.description.toLowerCase().includes(q) ||
        f.moduleName.toLowerCase().includes(q));
    },
    issues,
  };

  const serializer = createSerializer(plugins.codecs, {
    maxDepth: config.record.maxDepth,
    maxWidth: config.record.maxWidth,
    maxString: config.record.maxString,
  });

  return { config, log, bus, registry, plugins, serializer };
}

function pushUnique<T extends { id?: string; name?: string }>(list: T[], item: T, kind: string, moduleId: string, issues: string[]): void {
  const key = item?.id ?? item?.name;
  if (!key) {
    issues.push(`module '${moduleId}': ${kind} without id`);
    return;
  }
  if (list.some((x) => (x.id ?? x.name) === key)) {
    issues.push(`module '${moduleId}': duplicate ${kind} id '${key}'`);
    return;
  }
  list.push(item);
}
