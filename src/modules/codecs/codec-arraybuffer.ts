import type { Codec, Module } from '../../types.js';

/** Snapshot cap: buffers larger than this record a truncated prefix plus the true length. */
const MAX_BYTES = 0x10000;

function isSharedBuffer(value: unknown): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer;
}

function isLiveBuffer(value: unknown): boolean {
  if (typeof ArrayBuffer === 'undefined' || !(value instanceof ArrayBuffer)) return false;
  const ab = value as ArrayBuffer & { maxByteLength?: unknown };
  if (ab.byteLength > 0) return true;
  // A resizable buffer resized down to 0 is still live: maxByteLength keeps the capacity.
  return typeof ab.maxByteLength === 'number' && ab.maxByteLength > 0;
}

const m: Module = {
  id: 'codec-arraybuffer',
  name: 'ArrayBuffer Codec',
  category: 'codecs',
  description: 'Records ArrayBuffer and DataView contents with byte offsets and resizability, detects detached views, and refuses to snapshot SharedArrayBuffer memory.',
  keywords: ['arraybuffer', 'dataview', 'sharedarraybuffer', 'detached', 'codec'],
  features: [
    { id: 'codec-arraybuffer:buffer-roundtrip', name: 'Buffer round-trip', description: 'Live ArrayBuffer contents survive as byte arrays with byteLength, resizability, and maxByteLength capacity intact.', kind: 'codec' },
    { id: 'codec-arraybuffer:dataview-offsets', name: 'DataView offsets', description: 'DataViews are re-positioned at their original byteOffset inside a reconstructed host buffer so offset reads match after replay.', kind: 'codec' },
    { id: 'codec-arraybuffer:detached-detection', name: 'Detached detection', description: 'A DataView whose byteLength getter throws (or an underlying zero-capacity buffer) is recorded as detached instead of crashing the recorder.', kind: 'codec' },
    { id: 'codec-arraybuffer:shared-refusal', name: 'Shared refusal', description: 'SharedArrayBuffer is intentionally not snapshotted; it is recorded as an opaque refusal marker with its byteLength only.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-arraybuffer',
      name: 'ArrayBuffer Codec',
      detect(value: unknown): boolean {
        if (isSharedBuffer(value)) return true;
        if (value instanceof DataView) return true;
        return isLiveBuffer(value);
      },
      encode(value: unknown): unknown {
        if (isSharedBuffer(value)) {
          const sab = value as SharedArrayBuffer;
          return { kind: 'SharedArrayBuffer', refused: true, byteLength: sab.byteLength };
        }
        if (value instanceof DataView) {
          const dv = value as DataView;
          let byteLength: number;
          let byteOffset: number;
          let buffer: ArrayBufferLike;
          try {
            byteLength = dv.byteLength;
            byteOffset = dv.byteOffset;
            buffer = dv.buffer;
          } catch {
            // DataView.prototype.byteLength throws once the underlying buffer is detached.
            return { kind: 'DataView', detached: true };
          }
          const bytes: number[] = [];
          const view = new Uint8Array(buffer, byteOffset, byteLength);
          const cap = Math.min(byteLength, MAX_BYTES);
          for (let i = 0; i < cap; i++) bytes.push(view[i] as number);
          return { kind: 'DataView', byteOffset, byteLength, bytes, truncated: byteLength > MAX_BYTES };
        }
        const ab = value as ArrayBuffer & { resizable?: unknown; maxByteLength?: unknown };
        const byteLength = ab.byteLength;
        const bytes: number[] = [];
        const view = new Uint8Array(ab, 0, byteLength);
        const cap = Math.min(byteLength, MAX_BYTES);
        for (let i = 0; i < cap; i++) bytes.push(view[i] as number);
        const encoded: Record<string, unknown> = {
          kind: 'ArrayBuffer',
          byteLength,
          bytes,
          truncated: byteLength > MAX_BYTES,
          resizable: ab.resizable === true,
        };
        if (typeof ab.maxByteLength === 'number') encoded.maxByteLength = ab.maxByteLength;
        return encoded;
      },
      decode(data: unknown): unknown {
        const d = data as {
          kind?: string; byteLength?: unknown; byteOffset?: unknown; bytes?: unknown;
          detached?: boolean; resizable?: boolean; maxByteLength?: unknown;
        };
        if (d === null || typeof d !== 'object') return { $unknownCodecPayload: data };
        if (d.kind === 'SharedArrayBuffer') {
          return { $sharedBufferRefused: true, byteLength: d.byteLength ?? 0 };
        }
        if (d.kind === 'DataView') {
          if (d.detached === true) return new DataView(new ArrayBuffer(0));
          const offset = typeof d.byteOffset === 'number' ? d.byteOffset : 0;
          const len = typeof d.byteLength === 'number' ? d.byteLength : 0;
          const bytes = Array.isArray(d.bytes) ? (d.bytes as unknown[]) : [];
          const host = new ArrayBuffer(offset + len);
          const out = new Uint8Array(host);
          const usable = Math.min(bytes.length, len);
          for (let i = 0; i < usable; i++) out[offset + i] = Number(bytes[i]) & 0xff;
          return new DataView(host, offset, len);
        }
        if (d.kind === 'ArrayBuffer') {
          const len = typeof d.byteLength === 'number' ? d.byteLength : 0;
          const max = typeof d.maxByteLength === 'number' ? d.maxByteLength : undefined;
          const host = d.resizable === true && typeof max === 'number'
            ? new (ArrayBuffer as unknown as new (n: number, opts?: { maxByteLength?: number }) => ArrayBuffer)(len, { maxByteLength: max })
            : new ArrayBuffer(len);
          const out = new Uint8Array(host);
          const bytes = Array.isArray(d.bytes) ? (d.bytes as unknown[]) : [];
          const usable = Math.min(bytes.length, len);
          for (let i = 0; i < usable; i++) out[i] = Number(bytes[i]) & 0xff;
          return host;
        }
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
