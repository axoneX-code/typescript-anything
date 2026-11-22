import { createHash, timingSafeEqual } from 'node:crypto';
import type { CheckResult, GateCheck, Module } from '../../types.js';

/**
 * security-timing-safe — timing-safe comparison helpers. Equal-length
 * strings go through crypto.timingSafeEqual; different lengths are hashed
 * to fixed-size digests first, so content comparison is length-oblivious
 * (the length itself is public by design — the leak note). A gate check
 * runs the vector suite and a timing smoke with recorded per-op times.
 */

/** Content comparison that never short-circuits on a mismatched byte. */
export function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === bufB.length) return timingSafeEqual(bufA, bufB);
  return timingSafeEqual(sha256(bufA), sha256(bufB));
}

function sha256(buf: Buffer): Buffer {
  return createHash('sha256').update(buf).digest();
}

/** Hex-digest comparison (fixed width) — the common credential check shape. */
export function safeEqualHex(aHex: string, bHex: string): boolean {
  const a = hexTo32(aHex);
  const b = hexTo32(bHex);
  return timingSafeEqual(a, b);
}

function hexTo32(hex: string): Buffer {
  const norm = hex.trim().toLowerCase();
  if (!/^[0-9a-f]*$/.test(norm) || norm.length % 2 !== 0) {
    return createHash('sha256').update(String(hex)).digest();
  }
  const buf = Buffer.from(norm, 'hex');
  return buf.length === 32 ? buf : createHash('sha256').update(buf).digest();
}

interface Vector { a: string; b: string; want: boolean; label: string }

const VECTORS: readonly Vector[] = [
  { a: 'session-token-abc', b: 'session-token-abc', want: true, label: 'equal strings' },
  { a: 'session-token-abc', b: 'session-token-abd', want: false, label: 'same length, last byte differs (prefix attack)' },
  { a: 'session-token-abc', b: 'session-token-ab', want: false, label: 'shorter candidate' },
  { a: 'session-token-abc', b: 'session-token-abcde', want: false, label: 'longer candidate' },
  { a: '', b: '', want: true, label: 'empty vs empty' },
  { a: 'ünïcödé-key', b: 'ünïcödé-key', want: true, label: 'non-ascii equal' },
  { a: 'ünïcödé-key', b: 'ünïcödé-keY', want: false, label: 'non-ascii mismatch' },
  { a: 'deadbeef', b: 'deadbeef', want: true, label: 'hex equal' },
  { a: 'deadbeef', b: 'deadbeeF', want: false, label: 'hex case mismatch' },
  { a: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6', b: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d7', want: false, label: '32-byte digest mismatch' },
];

const timingSmokeCheck: GateCheck = {
  id: 'security-timing-safe:compare',
  name: 'Timing-safe compare vectors',
  severity: 'error',
  description: 'Runs the comparison vector suite plus a 200-round timing smoke with recorded per-op times; failures are hard, timings are informational.',
  run: (): CheckResult => {
    const id = 'security-timing-safe:compare';
    const failures: string[] = [];
    for (const v of VECTORS) {
      const got = safeEqual(v.a, v.b);
      if (got !== v.want) failures.push(`${v.label}: got ${got}, want ${v.want}`);
    }
    if (safeEqualHex('deadbeef', 'DEADBEEF') !== true) failures.push('hex digest compare: equal digests (case-folded) must compare true');
    if (safeEqualHex('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d7') !== false) failures.push('hex digest compare: different digests must compare false');
    const long = 'x'.repeat(256 * 1024);
    let minMs = Number.POSITIVE_INFINITY;
    let maxMs = 0;
    for (let i = 0; i < 200; i++) {
      const t0 = performance.now();
      safeEqual(long, i % 2 === 0 ? long : `${long}y`);
      const dt = performance.now() - t0;
      if (dt < minMs) minMs = dt;
      if (dt > maxMs) maxMs = dt;
    }
    const details = [
      `vectors: ${VECTORS.length} cases, ${failures.length} failed`,
      `leak note: content compares are length-oblivious (sha256-padded); the length itself is public by design`,
      `timing smoke: 200 compares of 256KiB payloads — min ${minMs.toFixed(3)}ms, max ${maxMs.toFixed(3)}ms, spread ${(maxMs - minMs).toFixed(3)}ms (informational, no threshold)`,
    ];
    if (failures.length > 0) {
      return { check: id, status: 'fail', severity: 'error', summary: `timing-safe compare regression: ${failures.length} vector(s) wrong`, details: [...details, ...failures] };
    }
    return { check: id, status: 'pass', severity: 'error', summary: `timing-safe compare: ${VECTORS.length}/${VECTORS.length} vectors correct, 256KiB timing smoke completed without a throw`, details };
  },
};

const m: Module = {
  id: 'security-timing-safe',
  name: 'Timing Safe',
  category: 'security',
  description: 'Timing-safe comparison helpers for secret-shaped data: equal-length values use crypto.timingSafeEqual, different lengths are sha256-padded first, and a gate check proves both on a vector suite with a timing smoke.',
  keywords: ['timing-safe', 'compare', 'constant-time', 'crypto', 'security'],
  features: [
    { id: 'security-timing-safe:compare', name: 'Timing-safe compare', description: 'safeEqual compares UTF-8 content without byte short-circuiting: equal lengths go straight to crypto.timingSafeEqual, unequal lengths are hashed to fixed 32-byte digests first.', kind: 'utility' },
    { id: 'security-timing-safe:constant-ish', name: 'Constant-ish', description: 'Both branches take the same code path shape and fixed-size comparisons, so mismatch position cannot be inferred from control flow; length differences are normalized by the digest.', kind: 'policy' },
    { id: 'security-timing-safe:leak-note', name: 'Leak note', description: 'The check states the honest bound: content is compared length-obliviously, but the length itself is public by design — no claim of fully constant time.', kind: 'policy' },
    { id: 'security-timing-safe:vector-tests', name: 'Vector tests', description: 'A 10-case vector suite (prefix attacks, length games, unicode, hex digests) plus a 200-round 256KiB timing smoke with min/max/spread reported.', kind: 'check' },
  ],
  register(ctx) {
    try { ctx.registerCheck(timingSmokeCheck); } catch (err) { ctx.log.warn(`security-timing-safe: registration failed: ${String(err)}`); }
  },
};

export default m;
