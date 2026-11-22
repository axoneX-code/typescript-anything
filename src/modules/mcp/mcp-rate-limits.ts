import type { CheckResult, GateCheck, GateContext, Module, ResolvedConfig } from '../../types.js';

/**
 * mcp-rate-limits — token-bucket rate limiting per MCP tool with refill and
 * burst behavior, all driven by an injectable clock so the gate check is
 * deterministic (no sleeps): take(n) admits while tokens last, refusals
 * carry a computed retryAfterMs, refill credits elapsed time capped at
 * capacity, and per-tool {capacity, refillPerSec} config merges over the
 * '*' fallback from config.raw.mcpRateLimits.
 */

interface ToolPolicy { capacity: number; refillPerSec: number }

const DEFAULT_TABLE: Readonly<Record<string, ToolPolicy>> = {
  'ta_ping': { capacity: 5, refillPerSec: 20 },
  'ta_slow_echo': { capacity: 2, refillPerSec: 1 },
  '*': { capacity: 10, refillPerSec: 5 },
};

interface Bucket { tokens: number; cap: number; rate: number; last: number }

/** Token bucket per tool; the clock is injected so tests are deterministic. */
class ToolLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly now: () => number,
    private readonly table: Readonly<Record<string, ToolPolicy>>,
  ) {}

  private bucket(tool: string): Bucket {
    let b = this.buckets.get(tool);
    if (b === undefined) {
      const cfg = this.table[tool] ?? this.table['*'] ?? { capacity: 10, refillPerSec: 5 };
      b = { tokens: cfg.capacity, cap: cfg.capacity, rate: cfg.refillPerSec, last: this.now() };
      this.buckets.set(tool, b);
    }
    return b;
  }

  /** Consume n tokens if available; refusals report remaining credit and a retry hint. */
  take(tool: string, n = 1): { allowed: boolean; remaining: number; retryAfterMs: number } {
    const b = this.bucket(tool);
    const elapsedMs = this.now() - b.last;
    if (elapsedMs > 0) {
      b.tokens = Math.min(b.cap, b.tokens + (elapsedMs / 1000) * b.rate);
      b.last = this.now();
    }
    if (b.tokens >= n) {
      b.tokens -= n;
      return { allowed: true, remaining: Math.floor(b.tokens), retryAfterMs: 0 };
    }
    const need = n - b.tokens;
    return { allowed: false, remaining: Math.floor(b.tokens), retryAfterMs: Math.ceil((need / b.rate) * 1000) };
  }
}

function isObj(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }

/** Merge config.raw.mcpRateLimits overrides (partial {capacity, refillPerSec} per tool) over the default table. */
function mergeTable(config: ResolvedConfig): Record<string, ToolPolicy> {
  const merged: Record<string, ToolPolicy> = {};
  for (const [tool, cfg] of Object.entries(DEFAULT_TABLE)) merged[tool] = { ...cfg };
  const raw = isObj(config.raw['mcpRateLimits']) ? config.raw['mcpRateLimits'] : null;
  if (raw !== null) {
    for (const [tool, value] of Object.entries(raw)) {
      if (!isObj(value)) continue;
      const base = merged[tool] ?? merged['*'] ?? { capacity: 10, refillPerSec: 5 };
      const capacity = typeof value['capacity'] === 'number' && value['capacity'] >= 1 ? Math.floor(value['capacity']) : base.capacity;
      const refillPerSec = typeof value['refillPerSec'] === 'number' && value['refillPerSec'] > 0 ? value['refillPerSec'] : base.refillPerSec;
      merged[tool] = { capacity, refillPerSec };
    }
  }
  return merged;
}

const rateLimitCheck: GateCheck = {
  id: 'mcp-rate-limits:tools',
  name: 'Per-tool token buckets',
  severity: 'warn',
  description: 'Deterministic (virtual-clock) self-test of the MCP rate limiter: bucket admission, burst refusal with retryAfterMs, refill recovery, per-tool capacities, and the * fallback.',
  run(gctx: GateContext): CheckResult {
    const id = 'mcp-rate-limits:tools';
    const failures: string[] = [];
    const details: string[] = [];
    const expect = (label: string, cond: boolean, extra = ''): void => {
      details.push(`${cond ? 'ok' : 'FAIL'}: ${label}${extra ? ` — ${extra}` : ''}`);
      if (!cond) failures.push(label);
    };
    try {
      let t = 1000;
      const limiter = new ToolLimiter(() => t, mergeTable(gctx.config));

      // bucket: capacity 5 admits a 3-take and tops out at 0 remaining
      const first = limiter.take('ta_ping', 3);
      expect('bucket: 3-token take admitted with 2 remaining', first.allowed && first.remaining === 2);
      const second = limiter.take('ta_ping', 2);
      expect('bucket: draining to capacity leaves 0 remaining', second.allowed && second.remaining === 0);

      // burst: the next take is refused with a positive retry hint
      const refused = limiter.take('ta_ping');
      expect('burst: take beyond capacity refused', !refused.allowed);
      expect('burst: refusal computes retryAfterMs from the refill rate', refused.retryAfterMs === 50, `${refused.retryAfterMs}ms`);

      // refill: 500ms at 20 tokens/s restores the bucket to capacity
      t += 500;
      const refilled = limiter.take('ta_ping');
      expect('refill: 500ms refill reopens the bucket (capped at capacity)', refilled.allowed, `remaining=${refilled.remaining}`);

      // per-tool config: ta_slow_echo holds only 2 burst tokens at 1 token/s
      const slowA = limiter.take('ta_slow_echo');
      const slowB = limiter.take('ta_slow_echo');
      expect('per-tool config: ta_slow_echo burst of 2 admitted', slowA.allowed && slowB.allowed);
      const slowC = limiter.take('ta_slow_echo');
      expect('per-tool config: third ta_slow_echo refused with ~1000ms retry', !slowC.allowed && slowC.retryAfterMs === 1000, `${slowC.retryAfterMs}ms`);

      // '*' fallback: an unconfigured tool falls back to the default bucket
      const fallback = limiter.take('ta_not_configured');
      expect('fallback: unconfigured tool admitted via the * policy', fallback.allowed && fallback.remaining === 9, `remaining=${fallback.remaining}`);

      if (failures.length > 0) return { check: id, status: 'fail', severity: 'warn', summary: `rate limiter self-test failed: ${failures.join('; ')}`, details };
      return { check: id, status: 'pass', severity: 'warn', summary: 'rate limiter holds: bucket admission, burst refusal with retryAfterMs, refill recovery, per-tool capacities, * fallback', details };
    } catch (err) {
      return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details };
    }
  },
};

const m: Module = {
  id: 'mcp-rate-limits',
  name: 'Rate Limits',
  category: 'mcp',
  description: 'Token-bucket rate limiting per MCP tool (gate check): capacity-capped buckets with injectable-clock refill, burst refusal with computed retry hints, and per-tool {capacity, refillPerSec} config merged from config.raw.mcpRateLimits over a * fallback.',
  keywords: ['mcp', 'rate-limit', 'token-bucket', 'refill', 'burst', 'throttle'],
  features: [
    { id: 'mcp-rate-limits:token-bucket', name: 'Token bucket', description: 'Every tool gets its own bucket; take(n) consumes n tokens while they last and reports floor-ed remaining credit alongside the verdict.', kind: 'check' },
    { id: 'mcp-rate-limits:refill', name: 'Refill', description: 'Elapsed time is credited continuously on every read (tokens + elapsed * refillPerSec, capped at capacity) against an injectable clock, making the gate check sleep-free and deterministic.', kind: 'check' },
    { id: 'mcp-rate-limits:burst-refusal', name: 'Burst refusal', description: 'A take beyond available tokens is refused instantly and carries retryAfterMs = ceil(neededTokens / refillPerSec * 1000), verified at 50ms and 1000ms for the two tool policies.', kind: 'check' },
    { id: 'mcp-rate-limits:per-tool-config', name: 'Per-tool config', description: 'The {capacity, refillPerSec} table defaults per tool with a * fallback and merges partial overrides from config.raw.mcpRateLimits (validated numbers only).', kind: 'policy' },
  ],
  register(ctx) {
    ctx.registerCheck(rateLimitCheck);
  },
};

export default m;
