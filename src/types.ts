/**
 * typescript-anything — core type contracts.
 *
 * This file is THE contract between the engine (cli, pipeline commands) and
 * every extension module under src/modules/**. Modules are self-describing:
 * they declare their id, category, human metadata, and a machine-verifiable
 * feature catalog, then plug real behavior into the pipeline through
 * the typed extension points of {@link ModuleContext}.
 */

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

/** Every module lives in exactly one category (mirrors src/modules/<dir>). */
export type Category =
  | 'codecs' | 'record' | 'diff' | 'fuzz' | 'gate' | 'bench'
  | 'port' | 'runtime' | 'adapters' | 'watch' | 'security' | 'report'
  | 'ai' | 'mcp' | 'kill' | 'swap' | 'state' | 'observ'
  | 'interop' | 'profile' | 'pm' | 'fw' | 'ci' | 'docs';

export const CATEGORIES: readonly Category[] = [
  'codecs', 'record', 'diff', 'fuzz', 'gate', 'bench',
  'port', 'runtime', 'adapters', 'watch', 'security', 'report',
  'ai', 'mcp', 'kill', 'swap', 'state', 'observ',
  'interop', 'profile', 'pm', 'fw', 'ci', 'docs',
];

/** How a declared feature manifests itself. Purely informational metadata. */
export type FeatureKind =
  | 'command' | 'check' | 'transform' | 'codec' | 'report' | 'adapter'
  | 'corpus' | 'hook' | 'analyzer' | 'utility' | 'generator' | 'policy'
  | 'detector';

/** A single, machine-countable capability of a module. */
export interface Feature {
  /** Globally unique, MUST be `<moduleId>:<kebab-name>`. */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly kind: FeatureKind;
}

// ---------------------------------------------------------------------------
// Evidence: recorded runtime cases
// ---------------------------------------------------------------------------

export interface CaseError {
  name: string;
  message: string;
  stackFingerprint?: string;
  cause?: CaseError;
}

/** One recorded execution: input, observed output (or thrown error). */
export interface Case {
  id: string;
  /** Name of the unit under test (export name / route / function label). */
  unit: string;
  /** Encoded input (survives the lossless codecs in this package). */
  input: unknown;
  /** Encoded observed output. */
  output?: unknown;
  /** Encoded observed error, if the unit threw. */
  error?: CaseError;
  meta?: Record<string, unknown>;
  ts: number;
}

// ---------------------------------------------------------------------------
// Pipeline artifacts (JSON/JSONL files under the artifacts dir, default .ta/)
// ---------------------------------------------------------------------------

export interface CaseDiff {
  id: string;
  unit: string;
  status: 'equal' | 'divergent' | 'error' | 'timeout';
  path?: string;
  reason?: string;
}

export interface DiffReport {
  total: number;
  equal: number;
  divergent: number;
  errors: number;
  cases: CaseDiff[];
  tolerance: Record<string, unknown>;
}

export interface CheckResult {
  check: string;
  status: 'pass' | 'fail' | 'warn' | 'skip';
  severity: 'error' | 'warn';
  summary: string;
  details: string[];
}

export interface GateReport {
  passed: boolean;
  checks: CheckResult[];
  startedAt: string;
  durationMs: number;
}

export interface Artifacts {
  analysis?: Record<string, unknown>;
  cases?: Case[];
  replay?: Case[];
  diff?: DiffReport;
  gate?: GateReport;
  bench?: Record<string, unknown>;
  fuzz?: Record<string, unknown>;
  shadow?: Record<string, unknown>;
  manifest?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Shared services
// ---------------------------------------------------------------------------

export interface Logger {
  debug(msg: string, ...args: unknown[]): void;
  info(msg: string, ...args: unknown[]): void;
  warn(msg: string, ...args: unknown[]): void;
  error(msg: string, ...args: unknown[]): void;
  table(rows: Record<string, unknown>[]): void;
}

export type EventName =
  | 'analyze:start' | 'analyze:file' | 'analyze:end'
  | 'record:before' | 'record:case' | 'record:after'
  | 'replay:before' | 'replay:case' | 'replay:after'
  | 'diff:before' | 'diff:case' | 'diff:after'
  | 'gate:before' | 'gate:check' | 'gate:after'
  | 'bench:before' | 'bench:after'
  | 'fuzz:before' | 'fuzz:case' | 'fuzz:after'
  | 'port:before' | 'port:file' | 'port:after'
  | 'report:before' | 'report:after'
  | 'watch:change'
  | 'ci:summary' | 'app:exit';

export type EventHandler = (payload: unknown) => void | Promise<void>;

export interface EventBus {
  on(event: EventName, handler: EventHandler): () => void;
  emit(event: EventName, payload?: unknown): Promise<void>;
}

/** Per-run scratch storage shared by all modules. */
export interface ExtensionStore {
  get<T>(key: string): T | undefined;
  set<T>(key: string, value: T): void;
  has(key: string): boolean;
}

// ---------------------------------------------------------------------------
// Extension point: codecs (lossless value encoding)
// ---------------------------------------------------------------------------

/**
 * A polymorphic value codec. The serializer wraps every encoded value as
 * `{ $codec: "<id>", v: <encoded> }`, so plain data can never collide with
 * codec output. Encode/decode receive an `encodeValue`/`decodeValue` callback
 * to serialize nested values recursively.
 */
export interface Codec {
  /** Matches the wrapping marker in recorded JSONL. */
  readonly id: string;
  readonly name: string;
  detect(value: unknown): boolean;
  encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown;
  decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown;
}

export interface Serializer {
  /** Losslessly JSON-able encoding of any value (incl. cycles, BigInt, ...). */
  encode(value: unknown): unknown;
  decode(data: unknown): unknown;
  /** decode(encode(v)) — used by doctor self-tests. */
  roundtrip(value: unknown): unknown;
}

// ---------------------------------------------------------------------------
// Extension point: diff tolerance rules
// ---------------------------------------------------------------------------

/**
 * First-match-wins comparison rule. `compare` may recurse into children via
 * the provided `recurse` callback (which applies the full rule chain again).
 */
export interface DiffRule {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  applies(a: unknown, b: unknown, path: string): boolean;
  compare(a: unknown, b: unknown, path: string, recurse: (a: unknown, b: unknown, path: string) => boolean): boolean;
}

// ---------------------------------------------------------------------------
// Extension point: fuzz corpora
// ---------------------------------------------------------------------------

/** Deterministic pseudo-random generator handed to corpus generators. */
export interface Rng {
  (): number;                      // float in [0, 1)
  int(min: number, max: number): number;   // inclusive
  pick<T>(items: readonly T[]): T;
  bool(): boolean;
  float(min: number, max: number): number;
  string(length: number): string;
  hex(bytes: number): string;
}

export interface Corpus {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly description?: string;
  /** Produce one adversarial input. MUST be deterministic given the rng. */
  generate(rng: Rng): unknown;
}

// ---------------------------------------------------------------------------
// Extension point: gate checks
// ---------------------------------------------------------------------------

export interface SpawnOptions {
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export interface SpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface GateCheck {
  readonly id: string;
  readonly name: string;
  readonly severity: 'error' | 'warn';
  readonly description: string;
  run(ctx: GateContext): Promise<CheckResult> | CheckResult;
}

export interface GateContext {
  projectRoot: string;
  config: ResolvedConfig;
  artifacts: Artifacts;
  log: Logger;
  spawn(cmd: string, args: string[], opts?: SpawnOptions): Promise<SpawnResult>;
  readFileText(relPath: string): string | null;
  listFiles(dir: string, filter?: (relPath: string) => boolean): string[];
}

// ---------------------------------------------------------------------------
// Extension point: report sections
// ---------------------------------------------------------------------------

export interface ReportContext {
  projectRoot: string;
  config: ResolvedConfig;
  artifacts: Artifacts;
  log: Logger;
  stats: { modules: number; features: number };
}

export interface ReporterSection {
  readonly id: string;
  readonly title: string;
  /** Lower order = earlier in the rendered report. Core sections use 0-999. */
  readonly order: number;
  readonly description?: string;
  render(ctx: ReportContext): string | Promise<string>;
}

// ---------------------------------------------------------------------------
// Extension point: port transforms (JS -> TS source rewriting)
// ---------------------------------------------------------------------------

export interface TypeSketch {
  kind: 'primitive' | 'union' | 'array' | 'tuple' | 'object' | 'map' | 'set' | 'function' | 'opaque';
  tsType: string;
  samples?: unknown[];
}

export interface EvidenceBundle {
  file: string;
  unit: string;
  cases: Case[];
}

export interface PortContext {
  config: ResolvedConfig;
  log: Logger;
  /** Infer a TS type string from observed runtime values. */
  inferType(values: unknown[], opts?: { maxUnionWidth?: number }): TypeSketch;
}

export interface PortTransform {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** Pure function source -> source. MUST be reversible when marked. */
  transform(source: string, evidence: EvidenceBundle, ctx: PortContext): string;
}

// ---------------------------------------------------------------------------
// Extension point: runtime adapters
// ---------------------------------------------------------------------------

export interface RunOpts {
  timeoutMs?: number;
  env?: Record<string, string>;
  args?: string[];
  cwd?: string;
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
}

export interface RuntimeAdapter {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  /** Is this runtime available on the current machine? */
  detect(): Promise<boolean> | boolean;
  runFile(file: string, opts?: RunOpts): Promise<RunResult>;
}

// ---------------------------------------------------------------------------
// Extension point: extra CLI commands and project analyzers
// ---------------------------------------------------------------------------

export interface ParsedArgs {
  positionals: string[];
  flags: Record<string, string | boolean>;
  raw: string[];
}

export interface CliContext {
  config: ResolvedConfig;
  log: Logger;
  app: App;
}

export interface CommandSpec {
  readonly name: string;
  readonly summary: string;
  readonly description?: string;
  readonly usage?: string;
  run(args: ParsedArgs, ctx: CliContext): Promise<number>;
}

export interface SourceFile {
  path: string;
  bytes: number;
  lines: number;
  ext: string;
  isTypescript: boolean;
  text?: string;
}

export interface Finding {
  analyzer: string;
  file: string;
  line?: number;
  message: string;
  severity: 'info' | 'warn' | 'error';
}

export interface AnalyzeContext {
  projectRoot: string;
  config: ResolvedConfig;
  files: SourceFile[];
  log: Logger;
}

export interface Analyzer {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  analyze(ctx: AnalyzeContext): Promise<Finding[]> | Finding[];
}

// ---------------------------------------------------------------------------
// The module contract itself
// ---------------------------------------------------------------------------

export interface ModuleContext {
  readonly moduleId: string;
  readonly log: Logger;
  readonly config: ResolvedConfig;
  /** Subscribe to any pipeline event. */
  on(event: EventName, handler: EventHandler): void;
  registerCodec(codec: Codec): void;
  registerCheck(check: GateCheck): void;
  registerCorpus(corpus: Corpus): void;
  registerDiffRule(rule: DiffRule): void;
  registerReporter(section: ReporterSection): void;
  registerPortTransform(transform: PortTransform): void;
  registerRuntime(adapter: RuntimeAdapter): void;
  registerCommand(command: CommandSpec): void;
  registerAnalyzer(analyzer: Analyzer): void;
  /** Per-run scratch storage (keyed by convention `<moduleId>:<key>`). */
  store: ExtensionStore;
}

export interface Module {
  /** kebab-case, globally unique, must equal the file name. */
  readonly id: string;
  readonly name: string;
  readonly category: Category;
  readonly description: string;
  readonly keywords?: readonly string[];
  /** 3-6 machine-countable features. Feature ids MUST start with `<id>:`. */
  readonly features: readonly Feature[];
  register(ctx: ModuleContext): void;
}

// ---------------------------------------------------------------------------
// Registry views
// ---------------------------------------------------------------------------

export interface ModuleRecordView {
  module: Module;
  file: string;
  featureCount: number;
}

export interface FeatureView {
  feature: Feature;
  moduleId: string;
  moduleName: string;
  category: Category;
}

export interface RegistryView {
  modules: ModuleRecordView[];
  features: FeatureView[];
  categories: { name: Category; count: number; features: number }[];
  moduleById(id: string): ModuleRecordView | undefined;
  featureById(id: string): FeatureView | undefined;
  featuresByCategory(category: Category): FeatureView[];
  search(query: string): FeatureView[];
  issues: string[];
}

export interface Plugins {
  codecs: Codec[];
  checks: GateCheck[];
  corpora: Corpus[];
  diffRules: DiffRule[];
  reporters: ReporterSection[];
  portTransforms: PortTransform[];
  runtimes: RuntimeAdapter[];
  commands: CommandSpec[];
  analyzers: Analyzer[];
}

/** A fully wired application: config + logger + bus + registry + plugins. */
export interface App {
  config: ResolvedConfig;
  log: Logger;
  bus: EventBus;
  registry: RegistryView;
  plugins: Plugins;
  serializer: Serializer;
}

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

export interface RecordOptions {
  cases: number;
  script: string | null;
  maxDepth: number;
  maxWidth: number;
  maxString: number;
}

export interface DiffOptions {
  profile: 'exact' | 'float' | 'loose';
  floatRelEps: number;
  unicodeNormalization: 'none' | 'NFC' | 'NFD' | 'NFKC' | 'NFKD';
  ignoreKeyOrder: boolean;
  setOrderInsensitive: boolean;
  minusZeroStrict: boolean;
  /** true = NaN counts as equal to NaN (float profile); false = exact mode flags it. */
  nanEquals: boolean;
}

export interface GateOptions {
  failOn: string[];
  sizeFactor: number;
  sizeSlackBytes: number;
  typecheck: boolean;
  tests: boolean;
}

export interface BenchOptions {
  samples: number;
  warmup: number;
  timeoutMs: number;
}

export interface FuzzOptions {
  seed: number;
  rounds: number;
  harvest: boolean;
}

export interface ReportOptions {
  format: 'markdown' | 'html' | 'json';
}

export interface PortOptions {
  mode: 'types-only' | 'skeleton' | 'full';
  outDir: string | null;
}

export interface ResolvedConfig {
  root: string;
  entry: string;
  artifactsDir: string;
  record: RecordOptions;
  diff: DiffOptions;
  gate: GateOptions;
  bench: BenchOptions;
  fuzz: FuzzOptions;
  report: ReportOptions;
  port: PortOptions;
  raw: Record<string, unknown>;
}
