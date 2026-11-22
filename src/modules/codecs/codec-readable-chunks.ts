import { Readable } from 'node:stream';
import type { Codec, Module } from '../../types.js';

/**
 * codec-readable-chunks — records a Node stream.Readable chunk sequence.
 * The stream is paused and its buffered chunks are drained synchronously
 * through read() (a bounded window), so the exact chunk sequence, the eof
 * flag, and the backpressure state at record time are all captured. Decoding
 * revives the sequence as a fresh sync+async iterable replay.
 */
const MAX_CHUNKS = 128;

/** Replay object: sync iterator + async iterable over the recorded chunks. */
interface ChunkReplay {
  readonly kind: 'chunk-replay';
  readonly eof: boolean;
  readonly truncated: boolean;
  next(): IteratorResult<unknown>;
  [Symbol.iterator](): ChunkReplay;
  [Symbol.asyncIterator](): AsyncIterator<unknown>;
}

function makeReplay(chunks: unknown[], eof: boolean, truncated: boolean): ChunkReplay {
  const replay: ChunkReplay = {
    kind: 'chunk-replay',
    eof,
    truncated,
    next(): IteratorResult<unknown> {
      if (chunks.length > 0) {
        return { value: chunks.shift(), done: false };
      }
      return { value: undefined, done: true };
    },
    [Symbol.iterator](): ChunkReplay {
      return replay;
    },
    [Symbol.asyncIterator](): AsyncIterator<unknown> {
      return {
        next: (): Promise<IteratorResult<unknown>> => Promise.resolve(replay.next()),
      };
    },
  };
  return replay;
}

const m: Module = {
  id: 'codec-readable-chunks',
  name: 'Stream Chunk Codec',
  category: 'codecs',
  description: 'Records Node stream.Readable chunk sequences losslessly: a bounded window of synchronously drained chunks, the eof flag, and the backpressure state, replayed as a fresh iterable on decode.',
  keywords: ['stream', 'readable', 'chunks', 'backpressure', 'codec', 'serialization'],
  features: [
    { id: 'codec-readable-chunks:chunk-window', name: 'Chunk window', description: 'Pauses the stream and drains up to 128 buffered chunks through read(); every chunk is encoded recursively via encodeValue, with a truncated flag when the window fills.', kind: 'codec' },
    { id: 'codec-readable-chunks:eof-flag', name: 'EOF flag', description: 'readableEnded / readable state is recorded as eof, distinguishing fully-ended streams from still-readable ones whose window only sampled the buffer.', kind: 'codec' },
    { id: 'codec-readable-chunks:backpressure-flag', name: 'Backpressure flag', description: 'isPaused(), readableFlowing and the pre-drain readableLength are captured; backpressure is derived as paused-or-not-flowing and recorded as a boolean.', kind: 'codec' },
    { id: 'codec-readable-chunks:decode-iterator', name: 'Decode iterator', description: 'Decode returns a fresh object that is both a sync iterator and an async iterable, yielding the decoded chunks in order and finishing done:true at eof.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-readable-chunks',
      name: 'Stream Chunk Codec',
      detect(value: unknown): boolean {
        return typeof Readable !== 'undefined' && value instanceof Readable;
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const stream = value as Readable;
        const wasPaused = stream.isPaused();
        const flowingBefore = stream.readableFlowing;
        const readableLengthBefore = stream.readableLength;
        try {
          stream.pause(); // drain the internal buffer deterministically
        } catch {
          // destroyed streams can refuse pause(); read() below still drains what it can
        }
        const chunks: unknown[] = [];
        let stoppedBy: 'window' | 'drained' | 'error' = 'drained';
        for (let n = 0; n < MAX_CHUNKS; n++) {
          let chunk: unknown;
          try {
            chunk = stream.read();
          } catch {
            stoppedBy = 'error';
            break;
          }
          if (chunk === null) break;
          chunks.push(encodeValue(chunk));
          if (n === MAX_CHUNKS - 1) stoppedBy = 'window';
        }
        if (stoppedBy === 'drained') stoppedBy = chunks.length === MAX_CHUNKS ? 'window' : 'drained';
        const truncated = stoppedBy === 'window' && stream.readable === true;
        if (!wasPaused && flowingBefore === true) {
          try {
            stream.resume(); // restore the pre-encode flowing state
          } catch {
            // best effort only
          }
        }
        return {
          kind: 'node-readable',
          chunks,
          chunkCount: chunks.length,
          truncated,
          stoppedBy,
          eof: stream.readableEnded === true || stream.readable === false,
          destroyed: stream.destroyed === true,
          backpressure: wasPaused || flowingBefore === false,
          flow: {
            isPaused: wasPaused,
            readableFlowing: flowingBefore,
            readableLengthBefore,
          },
          note: 'chunks are drained through read() while paused — the window records exactly what the buffer held at encode time',
        };
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; chunks?: unknown; eof?: unknown; truncated?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'node-readable') {
          return { $unknownCodecPayload: data };
        }
        const chunks = Array.isArray(d.chunks) ? d.chunks.map((c) => decodeValue(c)) : [];
        return makeReplay(chunks, d.eof === true, d.truncated === true);
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
