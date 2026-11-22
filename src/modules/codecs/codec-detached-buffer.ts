import type { Codec, Module } from '../../types.js';

/**
 * A detached ArrayBuffer and a genuinely empty fixed-size one are
 * observationally identical from outside (byteLength 0, no residual capacity,
 * no readable bytes), so this codec handles both under one marker.
 */
interface DetachedPayload {
  kind: 'detached';
  detached: true;
  byteLength: 0;
  maxByteLength: number;
  probes: { byteLength: number; maxByteLength: number };
  state: 'detached-or-empty';
  note: string;
}

/** Read both observable capacity fields without ever mutating the buffer. */
function capacityProbes(value: unknown): { byteLength: number; maxByteLength: number } {
  const ab = value as ArrayBuffer & { maxByteLength?: unknown };
  const max = typeof ab.maxByteLength === 'number' ? ab.maxByteLength : 0;
  return { byteLength: ab.byteLength, maxByteLength: max };
}

const m: Module = {
  id: 'codec-detached-buffer',
  name: 'Detached Buffer Codec',
  category: 'codecs',
  description: 'Detects ArrayBuffers whose bytes are gone (detached by transfer, or observationally identical zero-capacity buffers) and revives them as fresh empty buffers.',
  keywords: ['arraybuffer', 'detached', 'transfer', 'codec'],
  features: [
    { id: 'codec-detached-buffer:detach-detect', name: 'Detach detection', description: 'byteLength 0 combined with a collapsed maxByteLength capacity flags a buffer as detached; live resizable buffers shrunk to 0 keep their capacity and stay out of this codec.', kind: 'codec' },
    { id: 'codec-detached-buffer:transfer-after', name: 'Transfer aftermath', description: 'Buffers detached by structuredClone transfer or postMessage are caught after the fact through the byteLength/maxByteLength probe, since no detached flag exists in the language.', kind: 'codec' },
    { id: 'codec-detached-buffer:empty-revive', name: 'Empty revival', description: 'Decoding always returns a freshly allocated zero-byte ArrayBuffer, which is behaviourally identical to the recorded (unusable) buffer.', kind: 'codec' },
    { id: 'codec-detached-buffer:transferable-guard', name: 'Transferable guard', description: 'Encoding never performs transfer-based probing, so recording can never detach the source, and the revived buffer is a plain (non-shared) ArrayBuffer that stays transferable downstream.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-detached-buffer',
      name: 'Detached Buffer Codec',
      detect(value: unknown): boolean {
        if (typeof ArrayBuffer === 'undefined' || !(value instanceof ArrayBuffer)) return false;
        const probes = capacityProbes(value);
        if (probes.byteLength !== 0) return false; // still has bytes
        // A resizable buffer resized down to 0 keeps maxByteLength capacity — still live.
        return probes.maxByteLength === 0;
      },
      encode(value: unknown): unknown {
        const probes = capacityProbes(value);
        const payload: DetachedPayload = {
          kind: 'detached',
          detached: true,
          byteLength: 0,
          maxByteLength: probes.maxByteLength,
          probes,
          state: 'detached-or-empty',
          note: 'bytes are no longer readable; observationally identical to an empty buffer',
        };
        return payload;
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; detached?: boolean };
        if (d === null || typeof d !== 'object' || d.kind !== 'detached' || d.detached !== true) {
          return { $unknownCodecPayload: data };
        }
        // Fresh, non-shared, transferable buffer: safe to hand to structuredClone({transfer}) downstream.
        return new ArrayBuffer(0);
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
