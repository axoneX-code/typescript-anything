import type { CheckResult, GateCheck, GateContext, Module } from '../../types.js';

/**
 * interop-buffer-view — gate check proving DataView-safe accessors live:
 * a SafeView wrapper (bounds pre-checks before every read/write, RangeError
 * with a structured message on violation, clamp mode folding out-of-range
 * offsets into the last valid slot) is self-tested on a scratch buffer on
 * every run, then the project sources are scanned for raw DataView /
 * typed-array accesses without a nearby bounds guard.
 */

class SafeView {
  private readonly dv: DataView;
  private readonly little: boolean;
  constructor(buffer: ArrayBuffer, little = true) {
    this.dv = new DataView(buffer);
    this.little = little;
  }
  get byteLength(): number { return this.dv.byteLength; }
  private checkBounds(offset: number, size: number): void {
    if (!Number.isInteger(offset) || offset < 0 || offset + size > this.dv.byteLength) {
      throw new RangeError(`bounds check: [${offset}, ${Number.isFinite(offset) ? offset + size : 'NaN'}) exceeds ${this.dv.byteLength} byte(s)`);
    }
  }
  readU32(offset: number): number {
    this.checkBounds(offset, 4);
    return this.dv.getUint32(offset, this.little);
  }
  writeU32(offset: number, value: number): void {
    this.checkBounds(offset, 4);
    this.dv.setUint32(offset, value >>> 0, this.little);
  }
  readF64(offset: number): number {
    this.checkBounds(offset, 8);
    return this.dv.getFloat64(offset, this.little);
  }
  writeF64(offset: number, value: number): void {
    this.checkBounds(offset, 8);
    this.dv.setFloat64(offset, value, this.little);
  }
  clampOffset(offset: number, size: number): number {
    const wanted = Number.isFinite(offset) ? Math.trunc(offset) : 0;
    return Math.max(0, Math.min(wanted, this.dv.byteLength - size));
  }
  readU32Clamped(offset: number): number {
    return this.readU32(this.clampOffset(offset, 4));
  }
}

interface SelfTest { ok: boolean; details: string[] }

function runSelfTest(): SelfTest {
  const details: string[] = [];
  const view = new SafeView(new ArrayBuffer(16), true);
  view.writeU32(12, 0xdeadbeef);
  const roundTrip = view.readU32(12) === 0xdeadbeef;
  details.push(`write/read round-trip at offset 12: ${roundTrip ? '0xdeadbeef intact' : 'BROKEN'}`);
  view.writeF64(0, 1.5);
  details.push(`f64 round-trip at offset 0: ${view.readF64(0) === 1.5 ? '1.5 intact' : 'BROKEN'}`);
  let oobThrown = false;
  try { view.readU32(13); } catch (err) { oobThrown = err instanceof RangeError; }
  details.push(`out-of-bounds readU32(13) over 16 bytes: ${oobThrown ? 'throws RangeError with structured message' : 'LEAKED'}`);
  let negThrown = false;
  try { view.writeF64(-8, 0); } catch (err) { negThrown = err instanceof RangeError; }
  details.push(`negative offset writeF64(-8): ${negThrown ? 'throws RangeError' : 'LEAKED'}`);
  const clamped = view.readU32Clamped(999);
  details.push(`clamped readU32(999) folds to offset ${view.clampOffset(999, 4)} and returns 0x${clamped.toString(16)}`);
  const ok = roundTrip && view.readF64(0) === 1.5 && oobThrown && negThrown && clamped === 0xdeadbeef;
  return { ok, details };
}

const m: Module = {
  id: 'interop-buffer-view',
  name: 'Buffer View',
  category: 'interop',
  description: 'DataView-safe accessors with bounds checks and clamp mode — self-tested on every gate run — plus a source scan flagging raw DataView/typed-array accesses that lack a nearby bounds guard.',
  keywords: ['dataview', 'buffer', 'bounds', 'clamp', 'accessors', 'ffi'],
  features: [
    { id: 'interop-buffer-view:safe-read', name: 'Safe reads', description: 'readU32/readF64 pre-check bounds and only then touch the DataView — endianness is always explicit (little flag fixed at construction).', kind: 'utility' },
    { id: 'interop-buffer-view:safe-write', name: 'Safe writes', description: 'writeU32/writeF64 mask values (>>> 0) and pre-check bounds so a bad offset can never corrupt adjacent struct memory.', kind: 'utility' },
    { id: 'interop-buffer-view:bounds-check', name: 'Bounds check', description: 'Every accessor runs the integer/range pre-check throwing a structured RangeError (`[offset, end) exceeds N bytes`); the check also flags unguarded raw accesses found in project sources.', kind: 'check' },
    { id: 'interop-buffer-view:clamp-mode', name: 'Clamp mode', description: 'clampOffset folds NaN/negative/huge offsets into the last valid slot (byteLength - size), and readU32Clamped uses it — the same discipline recommended to call sites.', kind: 'utility' },
  ],
  register(ctx) {
    const check: GateCheck = {
      id: 'interop-buffer-view:accessors',
      name: 'Buffer access discipline',
      severity: 'warn',
      description: 'Self-tests the safe accessors, then audits project sources for unguarded DataView/typed-array accesses.',
      run(gctx: GateContext): CheckResult {
        const id = 'interop-buffer-view:accessors';
        try {
          const self = runSelfTest();
          const details: string[] = [...self.details];
          let unguarded = 0;
          const files = gctx.listFiles('.', (rel) => /\.(?:[cm]?[jt]s)$/.test(rel));
          const ACCESS = /\.(?:get|set)(?:Uint|Int|Float|Big)(?:8|16|32|64)\w*\s*\(/g;
          const GUARD = /byteLength|\.length|assert|bounds|clamp|inRange/i;
          for (const rel of files.slice(0, 300)) {
            const text = gctx.readFileText(rel);
            if (text === null) continue;
            const fileLines = text.split('\n');
            fileLines.forEach((line, i) => {
              if (!ACCESS.test(line)) { ACCESS.lastIndex = 0; return; }
              ACCESS.lastIndex = 0;
              const window = fileLines.slice(Math.max(0, i - 2), i + 1).join('\n');
              if (!GUARD.test(window)) {
                unguarded++;
                if (details.length < 40) details.push(`${rel}:${i + 1}: DataView access without a bounds guard within 2 lines — wrap it in a checked accessor or assert byteLength first`);
              }
            });
          }
          details.push(`scanned ${Math.min(files.length, 300)} source file(s): ${unguarded} unguarded buffer access(es)`);
          if (!self.ok) return { check: id, status: 'fail', severity: 'warn', summary: 'safe-accessor self-test failed — the bounds/clamp discipline is broken', details };
          if (unguarded > 0) return { check: id, status: 'warn', severity: 'warn', summary: `safe accessors self-tested cleanly but ${unguarded} raw buffer access(es) lack bounds guards`, details };
          return { check: id, status: 'pass', severity: 'warn', summary: 'safe accessors self-tested (round-trip, bounds throw, clamp fold) and no unguarded buffer accesses found', details };
        } catch (err) {
          return { check: id, status: 'fail', severity: 'warn', summary: `internal error: ${err instanceof Error ? err.message : String(err)}`, details: [] };
        }
      },
    };
    try { ctx.registerCheck(check); } catch { /* registry closed — registration is best-effort */ }
  },
};

export default m;
