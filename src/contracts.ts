/**
 * contracts.ts — shared types and registry interfaces for typescript-anything.
 *
 * Every extensibility surface is a REGISTRY with the same shape, so the
 * feature index can be counted from real code instead of marketing:
 *   FUZZ_GENERATORS   (src/fuzzgen.ts)
 *   GATE_RULES        (src/gaterules.ts)
 *   RENDERERS         (src/renderers.ts)
 *   DOCTOR_CHECKS     (src/doctorchecks.ts)
 *   CODECS            (src/codec.ts)
 *   MCP_TOOLS         (src/mcp.ts)
 *   COMMANDS          (src/cli.ts, mirrored into featureindex.ts)
 *
 * This module has NO imports except types; it is safe to depend on from
 * anywhere (no cycles).
 */

import type { Meta } from "./util.js";

// ---------------------------------------------------------------------------
// Deterministic random source for fuzz generators
// ---------------------------------------------------------------------------

export interface Rnd {
  /** float in [0, 1) */
  next(): number;
  /** integer in [min, max], inclusive */
  int(min: number, max: number): number;
  pick<T>(arr: readonly T[]): T;
  /** true with probability p (default 0.5) */
  bool(p?: number): boolean;
  /** random ascii/latin string of length n */
  str(n: number): string;
  /** n random hex chars */
  hex(n: number): string;
  /** finite double, full range including denormals */
  float(): number;
  /** random bigint with the given number of bits (1..256) */
  bigInt(bits: number): bigint;
  /** random Date in [0000-01-01, 275760-09-13] or an invalid one */
  date(): Date;
  /** n random bytes */
  bytes(n: number): Uint8Array;
}

// ---------------------------------------------------------------------------
// Fuzz generators (adversarial case generation)
// ---------------------------------------------------------------------------

export interface FuzzGenerator {
  /** stable machine id, kebab-case, unique */
  id: string;
  /** one-line human name */
  name: string;
  /** one of: string | unicode | number | bigint | date | array | object | regex | misc */
  category: string;
  /** free-form tags for selection, e.g. ["string", "unicode", "astral"] */
  tags: string[];
  /** why this input is a trap, one sentence (goes into docs) */
  trap: string;
  /** produce one adversarial value */
  gen(rnd: Rnd): unknown;
}

// ---------------------------------------------------------------------------
// Gates (definition of done)
// ---------------------------------------------------------------------------

export interface ExecOut {
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
}

export interface DiffSummaryLite {
  total: number;
  passed: number;
  failed: number;
  missing: number;
  staleKnown: number;
  stalled: boolean;
}

export interface BenchFnRow {
  fn: string;
  origNs: number;
  portNs: number;
  speedup: number;
}

export interface BenchSummaryLite {
  fns: BenchFnRow[];
  geoSpeedup: number;
  significant: boolean;
  pValue?: number;
  samples: number;
}

export interface GateOutcomeLite {
  passed: boolean;
  counts: { pass: number; fail: number; warn: number; skip: number };
  failed: string[];
  warned: string[];
}

export interface GateCtx {
  cwd: string;
  /** port id (e.g. "slugify") */
  port: string;
  /** absolute .tsa/ports/<id> */
  portDir: string;
  meta: Meta;
  /** merged config accessor: get("gate.size.maxGrowth", 3) */
  accessor: { get<T>(path: string, fallback: T): T };
  /** port LOC (non-comment, non-blank) */
  portLoc: number;
  /** original module LOC (non-comment, non-blank) */
  sourceLoc: number;
  /** number of recorded cases */
  casesCount: number;
  /** number of cases that returned ok (per fn map too) */
  okCases: { [fn: string]: number };
  diff: DiffSummaryLite | null;
  bench: BenchSummaryLite | null;
  enabled: boolean;
  /** marker round-trip integrity verified (only meaningful when enabled) */
  markerOk: boolean;
  staleRecording: boolean;
  /** read a text file (relative to cwd or absolute); undefined when missing */
  readText(relPath: string): string | undefined;
  /** run a command with a timeout (default 120s) */
  exec(cmd: string, args: string[], opts?: { timeoutMs?: number }): ExecOut;
}

export interface GateResult {
  passed: boolean;
  /** short metric summary, e.g. "142 LOC vs limit 446" */
  metric?: string;
  /** expected value, for tables */
  expected?: string;
  /** actual value, for tables */
  actual?: string;
  details?: string[];
  /** how to fix, shown on failure */
  fix?: string;
}

export interface GateRule {
  /** stable machine id, kebab-case, unique */
  id: string;
  name: string;
  /** one of: correctness | api | hygiene | size | perf | ops | security | meta */
  category: string;
  /** error: blocks enable; warn: advisory */
  severity: "error" | "warn";
  defaultOn: boolean;
  /** one-sentence docs */
  docs: string;
  run(ctx: GateCtx): GateResult | Promise<GateResult>;
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------

export interface PortSummary {
  port: string;
  lang?: string;
  module?: string;
  functions: string[];
  recorded?: number;
  diff?: DiffSummaryLite | null;
  bench?: BenchSummaryLite | null;
  gate?: GateOutcomeLite | null;
  enabled?: boolean;
  canaryPct?: number;
  evidenceCount?: number;
  unknowns?: number;
  lastError?: string;
}

export interface AuditEntryLite {
  ts: string;
  actor: string;
  action: string;
  target: string;
  detail?: string;
  hash: string;
}

export interface ReportDoc {
  tool: string;
  version: string;
  generatedAt: string;
  cwd: string;
  command: string;
  ports: PortSummary[];
  /** pipeline stage timings when run through `go` */
  stages?: { stage: string; ok: boolean; ms: number; summary: string }[];
  doctor?: { id: string; name: string; status: string; message: string }[];
  audit?: AuditEntryLite[];
  features?: { count: number; categories: { name: string; count: number }[] };
  meta?: Record<string, unknown>;
}

export interface Renderer {
  /** stable machine id */
  id: string;
  name: string;
  /** file extension including the dot */
  ext: string;
  render(doc: ReportDoc): string;
}

// ---------------------------------------------------------------------------
// Doctor
// ---------------------------------------------------------------------------

export interface DoctorCtx {
  cwd: string;
  accessor: { get<T>(path: string, fallback: T): T };
  readText(relPath: string): string | undefined;
  exec(cmd: string, args: string[], opts?: { timeoutMs?: number }): ExecOut;
  nodeVersion: string;
  platform: string;
  arch: string;
  /** absolute .tsa/ports */
  portsRoot: string;
  hasPortsRoot: boolean;
  stateExists: boolean;
  configExists: boolean;
  /** port ids found under .tsa/ports */
  portIds: string[];
}

export interface DoctorResult {
  status: "pass" | "warn" | "fail" | "skip";
  message: string;
  fix?: string;
}

export interface DoctorCheck {
  id: string;
  name: string;
  /** one of: runtime | toolchain | workspace | integrity | docs */
  category: string;
  docs: string;
  run(ctx: DoctorCtx): DoctorResult | Promise<DoctorResult>;
}

// ---------------------------------------------------------------------------
// Evidence (rea-style: confidence-graded records + unknowns ledger)
// ---------------------------------------------------------------------------

export type Confidence = "observed" | "derived" | "inferred";

export interface EvidenceRecord {
  id: string;
  unit?: string;
  kind: string;
  confidence: Confidence;
  statement: string;
  authority: string;
  locations: string[];
  limitations: string[];
  createdAt: string;
}

export interface UnknownRecord {
  id: string;
  question: string;
  why: string;
  openedAt: string;
  resolvedAt?: string;
}

// ---------------------------------------------------------------------------
// Audit trail (hash-chained, append-only)
// ---------------------------------------------------------------------------

export interface AuditEntry {
  ts: string;
  actor: string;
  action: string;
  target: string;
  detail?: string;
  prevHash: string;
  hash: string;
}

// ---------------------------------------------------------------------------
// CLI plumbing (typed command table)
// ---------------------------------------------------------------------------

export interface FlagSpec {
  long: string;
  short?: string;
  type: "bool" | "string" | "number" | "list" | "enum";
  choices?: string[];
  default?: unknown;
  desc: string;
}

export interface CommandSpec {
  name: string;
  group: string;
  summary: string;
  usage?: string;
  flags?: FlagSpec[];
  hidden?: boolean;
}

// ---------------------------------------------------------------------------
// Feature index (machine-counted, never hand-waved)
// ---------------------------------------------------------------------------

export interface FeatureDesc {
  id: string;
  name: string;
  category: string;
  detail?: string;
}
