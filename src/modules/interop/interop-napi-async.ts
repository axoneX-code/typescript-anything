import type { Module, PortTransform } from '../../types.js';

/**
 * interop-napi-async — scans the ported source for async-worker patterns
 * (`// napi-async: work <fn> [queue=N workers=N tsfn cancel backpressure=…]`
 * markers, or direct napi_create_async_work / thread-safe-function usage)
 * and appends a reversible, comment-fenced scaffolding block: a tsfn bridge
 * spec, the bounded work-queue parameters, the cancellation ordering, the
 * backpressure policy, and a generated typed wrapper per work function.
 */

const MARKER = /^\s*\/\/\s*napi-async:\s*work\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\[(.*)\])?\s*$/;

const USAGE_RES: readonly { re: RegExp; api: string }[] = [
  { re: /\bnapi_create_threadsafe_function\b/, api: 'napi_create_threadsafe_function' },
  { re: /\bnapi_create_async_work\b/, api: 'napi_create_async_work' },
  { re: /\bnapi_queue_async_work\b/, api: 'napi_queue_async_work' },
  { re: /\btsfn\b|\bthread.?safe.?function\b/i, api: 'thread-safe function (tsfn)' },
];

interface WorkSpec {
  fn: string;
  queue: number;
  workers: number;
  tsfn: boolean;
  cancel: boolean;
  backpressure: 'block' | 'drop';
  line: number;
}

function parseSpec(name: string, rawFlags: string, line: number): WorkSpec {
  const spec: WorkSpec = { fn: name, queue: 64, workers: 4, tsfn: false, cancel: false, backpressure: 'block', line };
  for (const token of rawFlags.split(/[\s,]+/).filter((t) => t !== '')) {
    const kv = /^(queue|workers)=(\d+)$/.exec(token);
    if (kv) {
      const v = Number(kv[2]);
      if (kv[1] === 'queue') spec.queue = Math.max(1, Math.min(4096, v));
      else spec.workers = Math.max(1, Math.min(64, v));
    }
    if (token === 'tsfn') spec.tsfn = true;
    if (token === 'cancel') spec.cancel = true;
    const bp = /^backpressure=(block|drop)$/.exec(token);
    if (bp) spec.backpressure = bp[1] as 'block' | 'drop';
  }
  return spec;
}

function appendBlock(source: string, lines: string[]): string {
  const lead = source === '' || source.endsWith('\n') ? '' : '\n';
  return `${source}${lead}// ta-napi-async BEGIN\n${lines.join('\n')}\n// ta-napi-async END\n`;
}

const transform: PortTransform = {
  id: 'interop-napi-async:scaffold-emit',
  name: 'NAPI async scaffolding emitter',
  description: 'Emits napi-async scaffolding (tsfn bridge, bounded queue, cancel ordering, backpressure policy) from detected async-worker patterns.',
  transform(source) {
    const lines = source.split('\n');
    const specs: WorkSpec[] = [];
    for (let i = 0; i < lines.length; i++) {
      const m = MARKER.exec(lines[i] ?? '');
      if (!m) continue;
      specs.push(parseSpec(m[1] ?? 'unnamed', m[2] ?? '', i + 1));
    }
    const usedApis = USAGE_RES.filter((u) => u.re.test(source)).map((u) => u.api);
    const out: string[] = [];
    if (specs.length === 0 && usedApis.length === 0) {
      out.push('// no napi-async markers or napi async API usage found — no scaffolding to emit');
      return appendBlock(source, out);
    }
    const tsfnImplied = usedApis.length > 0;
    out.push(`// napi-async scaffolding for ${specs.length} work pattern(s); detected APIs: ${usedApis.join(', ') || 'none (marker-only)'}`);
    for (const s of specs) {
      const usesTsfn = s.tsfn || tsfnImplied;
      out.push(`// ${s.fn} (line ${s.line}): queue=${s.queue} workers=${s.workers} — in-flight ceiling ${s.queue + s.workers}`);
      if (usesTsfn) {
        out.push(`//   tsfn bridge: napi_create_threadsafe_function(env, call_js_cb, ctx=${s.fn}_ctx, max_queue_size=${s.queue}) — results cross threads via call_js_cb on the loop`);
      } else {
        out.push(`//   no tsfn: results must already be marshalled on the loop thread (napi_async_complete)`);
      }
      out.push(`//   work queue: bounded FIFO — enqueue while depth < ${s.queue}; a full queue triggers the backpressure policy`);
      if (s.backpressure === 'block') {
        out.push(`//   backpressure (block): queue-full surfaces EAGAIN to the caller — honest back-pressure, caller retries`);
      } else {
        out.push(`//   backpressure (drop): oldest queued unit is discarded and counted in a dropped counter — latency wins, results must be idempotent`);
      }
      if (s.cancel) {
        out.push(`//   cancel ordering: AbortSignal -> napi_cancel_threadsafe_function -> drain in-flight callbacks -> napi_delete_async_work (guaranteed order, no leaked work)`);
      } else {
        out.push(`//   no cancellation path declared — queued work for ${s.fn} cannot be aborted once submitted`);
      }
      out.push(`//   generated wrapper: export function ${s.fn}Async(...args: unknown[]): Promise<unknown>; // submits { fn: '${s.fn}', args } to the queue`);
    }
    return appendBlock(source, out);
  },
};

const m: Module = {
  id: 'interop-napi-async',
  name: 'NAPI Async',
  category: 'interop',
  description: 'Generates NAPI async-worker scaffolding from detected patterns — thread-safe function bridges, bounded work queues with in-flight ceilings, a fixed cancellation ordering, and explicit block/drop backpressure policies.',
  keywords: ['napi', 'async', 'tsfn', 'worker', 'queue', 'backpressure', 'cancel'],
  features: [
    { id: 'interop-napi-async:tsfn-bridge', name: 'Tsfn bridge', description: 'Marks (or detected napi_create_threadsafe_function usage) emit a bridge spec: env + call_js_cb + context + max_queue_size wired to the declared queue capacity.', kind: 'generator' },
    { id: 'interop-napi-async:bounded-queue', name: 'Bounded work queue', description: 'queue=/workers= markers (defaults 64/4, clamped to 4096/64) define the bounded FIFO and the in-flight ceiling (queue + workers) per work function.', kind: 'generator' },
    { id: 'interop-napi-async:cancel-ordering', name: 'Cancel ordering', description: 'The cancel flag emits the fixed abort sequence (AbortSignal -> cancel tsfn -> drain callbacks -> delete async work); its absence is called out as unabortable work.', kind: 'policy' },
    { id: 'interop-napi-async:backpressure-policy', name: 'Backpressure policy', description: 'backpressure=block surfaces EAGAIN on a full queue (caller retries); backpressure=drop discards the oldest queued unit with a dropped counter and requires idempotent results.', kind: 'policy' },
  ],
  register(ctx) {
    try { ctx.registerPortTransform(transform); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
