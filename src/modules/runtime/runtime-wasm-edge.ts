import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Module, ModuleContext, RunOpts, RunResult, RuntimeAdapter } from '../../types.js';

/** Edge-simulated heap ceiling for JS runs (node --max-old-space-size, MB). */
const EDGE_HEAP_MB = 128;
const DEFAULT_TIMEOUT_MS = 20_000;
const PROBE_RUNS = 20;

/** Minimal structural WebAssembly surface (avoids lib-dependent global types). */
interface WasmApi {
  validate(bytes: Uint8Array): boolean;
  compile(bytes: Uint8Array): Promise<unknown>;
  instantiate(bytes: Uint8Array): Promise<WasmInstantiateResult>;
}
/** The one-arg instantiate overload: {module, instance}; the exports field covers the two-arg form. */
interface WasmInstantiateResult {
  module?: unknown;
  instance?: { exports?: Record<string, unknown> };
  exports?: Record<string, unknown>;
}
const wasm = (globalThis as { WebAssembly?: WasmApi }).WebAssembly;

/**
 * Hand-assembled wasm binary: (module (func (export "add") (param i32 i32)
 * (result i32) local.get 0 local.get 1 i32.add)) — 41 bytes, used both as the
 * capability probe and as the bench subject.
 */
const ADD_MODULE = new Uint8Array([
  0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
  0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
  0x03, 0x02, 0x01, 0x00,
  0x07, 0x07, 0x01, 0x03, 0x61, 0x64, 0x64, 0x00, 0x00,
  0x0a, 0x09, 0x01, 0x07, 0x00, 0x20, 0x00, 0x20, 0x01, 0x6a, 0x0b,
]);

async function runChild(cmd: string, args: string[], o: { cwd?: string; env?: Record<string, string>; timeoutMs: number }): Promise<RunResult> {
  return new Promise<RunResult>((resolve) => {
    const started = performance.now();
    let settled = false;
    let timedOut = false;
    let stdout = '';
    let stderr = '';
    let child: ChildProcess;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = (): number => Math.round((performance.now() - started) * 1000) / 1000;
    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, durationMs: elapsed() });
    };
    try {
      child = spawn(cmd, args, { cwd: o.cwd, env: o.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ code: 127, stdout: '', stderr: `spawn failed: ${String(err)}`, timedOut: false, durationMs: elapsed() });
      return;
    }
    child.stdout?.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr?.on('data', (c: Buffer) => { stderr += c.toString(); });
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* child already gone */ }
    }, o.timeoutMs);
    child.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve({ code: 127, stdout, stderr: stderr + String(err), timedOut: false, durationMs: elapsed() });
    });
    child.on('close', (code: number | null) => finish(code));
  });
}

/** Run a .wasm file directly: validate, instantiate, list exports, call add(2,3) when present. */
async function probeWasmFile(file: string): Promise<RunResult> {
  const started = performance.now();
  let bytes: Uint8Array;
  try {
    const buf = await fsp.readFile(file);
    bytes = new Uint8Array(buf);
  } catch (err) {
    return { code: 127, stdout: '', stderr: `wasm read failed: ${String(err)}`, timedOut: false, durationMs: performance.now() - started };
  }
  if (!wasm || !wasm.validate(bytes)) {
    return { code: 3, stdout: '', stderr: `wasm validate failed: ${file} (${bytes.byteLength} bytes) is not a valid module`, timedOut: false, durationMs: performance.now() - started };
  }
  const lines = [`wasm: validated ${bytes.byteLength} byte(s) from ${file}`];
  try {
    const res = await wasm.instantiate(bytes);
    // one-arg instantiate yields {module, instance}; the exports field covers the two-arg form
    const exports = res.instance?.exports ?? res.exports;
    if (!exports) {
      return { code: 4, stdout: lines.join('\n') + '\n', stderr: `wasm instantiate produced no exports: ${file}`, timedOut: false, durationMs: performance.now() - started };
    }
    const names = Object.keys(exports);
    lines.push(`wasm: ${names.length} export(s): ${names.join(', ') || '(none)'}`);
    const add = exports['add'];
    if (typeof add === 'function') {
      const fn = add as (...nums: number[]) => unknown;
      const out = fn(2, 3);
      lines.push(`wasm: add(2, 3) = ${String(out)}`);
    }
    return { code: 0, stdout: lines.join('\n') + '\n', stderr: '', timedOut: false, durationMs: performance.now() - started };
  } catch (err) {
    return { code: 4, stdout: lines.join('\n') + '\n', stderr: `wasm instantiate failed: ${String(err)}`, timedOut: false, durationMs: performance.now() - started };
  }
}

const wasmEdgeAdapter: RuntimeAdapter = {
  id: 'wasm-edge',
  name: 'WASM Edge',
  description:
    'Simulates a wasm-capable edge runtime: JS files run under a 128MB heap ceiling with pinned env, .wasm files are validated, instantiated, and probed directly, and wasm instantiation cost is benchmarked at registration.',

  /** The runtime is available when the host WebAssembly can validate the probe module. */
  detect(): boolean {
    try {
      return wasm !== undefined && wasm.validate(ADD_MODULE);
    } catch {
      return false;
    }
  },

  async runFile(file: string, opts: RunOpts = {}): Promise<RunResult> {
    if (file.toLowerCase().endsWith('.wasm')) return probeWasmFile(file);
    const cwd = opts.cwd ?? process.cwd();
    // edge constraints: 128MB heap cap (worker-style), production env, pinned timezone
    const env = {
      ...process.env,
      ...opts.env,
      NODE_ENV: 'production',
      TZ: 'UTC',
      TA_EDGE_SIM: 'wasm-edge',
    } as Record<string, string>;
    const args = [`--max-old-space-size=${EDGE_HEAP_MB}`, file, ...(opts.args ?? [])];
    return runChild(process.execPath, args, { cwd, env, timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  },
};

/** Benchmark instantiation cost of the probe module; stashed for reports. */
async function benchProbe(ctx: ModuleContext): Promise<void> {
  if (!wasm) return;
  const times: number[] = [];
  for (let i = 0; i < PROBE_RUNS; i++) {
    const t0 = performance.now();
    await wasm.instantiate(ADD_MODULE);
    times.push(performance.now() - t0);
  }
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  ctx.store.set('runtime-wasm-edge:probe-bench', {
    runs: PROBE_RUNS,
    meanMs: Math.round(mean * 1000) / 1000,
    maxMs: Math.round(Math.max(...times) * 1000) / 1000,
    moduleBytes: ADD_MODULE.byteLength,
  });
}

const m: Module = {
  id: 'runtime-wasm-edge',
  name: 'WASM Edge',
  category: 'runtime',
  description: 'Registers the wasm-capable edge runtime simulation: 128MB-heap-constrained JS runs with pinned env, direct .wasm validation/instantiation/probing, and a registration-time instantiation benchmark stashed in the extension store.',
  keywords: ['wasm', 'edge', 'runtime', 'heap', 'constraints', 'probe'],
  features: [
    { id: 'runtime-wasm-edge:detect', name: 'Wasm detect', description: 'detect() validates the hand-assembled 40-byte add module through the host WebAssembly — a real capability probe, not a version string.', kind: 'adapter' },
    { id: 'runtime-wasm-edge:constraints', name: 'Edge constraints', description: 'JS files run under --max-old-space-size=128 (worker-style heap ceiling) with NODE_ENV=production, TZ=UTC, TA_EDGE_SIM=wasm-edge pinned into the environment.', kind: 'adapter' },
    { id: 'runtime-wasm-edge:bench', name: 'Instantiate bench', description: 'At registration the adapter instantiates the probe module 20 times and stores mean/max instantiation cost in the extension store for downstream reports.', kind: 'utility' },
    { id: 'runtime-wasm-edge:probe', name: 'Wasm file probe', description: 'runFile on a .wasm path validates the bytes, instantiates the module, lists its exports on stdout, and calls add(2,3) when the export exists — exit 3 invalid, 4 instantiate failure.', kind: 'adapter' },
  ],
  register(ctx) {
    ctx.registerRuntime(wasmEdgeAdapter);
    void benchProbe(ctx).catch(() => ctx.log.warn('runtime-wasm-edge: probe bench skipped — WebAssembly unavailable'));
  },
};

export default m;
