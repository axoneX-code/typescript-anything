import type { Codec, Module } from '../../types.js';

interface BlobLike {
  size: number;
  type: string;
  name?: string;
  lastModified?: number;
}

function blobConstructor(): (new (bits: unknown[], opts?: { type?: string }) => unknown) | undefined {
  const ctor = (globalThis as Record<string, unknown>).Blob;
  return typeof ctor === 'function'
    ? (ctor as new (bits: unknown[], opts?: { type?: string }) => unknown)
    : undefined;
}

function fileConstructor(): (new (bits: unknown[], name: string, opts?: { type?: string; lastModified?: number }) => unknown) | undefined {
  const ctor = (globalThis as Record<string, unknown>).File;
  return typeof ctor === 'function'
    ? (ctor as new (bits: unknown[], name: string, opts?: { type?: string; lastModified?: number }) => unknown)
    : undefined;
}

const m: Module = {
  id: 'codec-blob-like',
  name: 'Blob-like Codec',
  category: 'codecs',
  description: 'Records Blob and File metadata (size, MIME type, name, lastModified) synchronously; the byte payload needs async APIs, so it is marked opaque rather than guessed.',
  keywords: ['blob', 'file', 'metadata', 'codec', 'serialization'],
  features: [
    { id: 'codec-blob-like:blob-metadata', name: 'Blob metadata', description: 'Blob size and MIME type are captured from the sync properties; the payload is marked opaque because arrayBuffer()/text() are async.', kind: 'codec' },
    { id: 'codec-blob-like:file-fields', name: 'File fields', description: 'File instances additionally record name and lastModified so revived File objects keep their identity fields.', kind: 'codec' },
    { id: 'codec-blob-like:size-capture', name: 'Size capture', description: 'The reported byte size is recorded exactly, giving diffs a stable observable even when bytes themselves are opaque.', kind: 'codec' },
    { id: 'codec-blob-like:type-preserve', name: 'Type preservation', description: 'The Blob.type string (including empty and exotic MIME values) round-trips into the revived Blob or File constructor options.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-blob-like',
      name: 'Blob-like Codec',
      detect(value: unknown): boolean {
        const BlobCtor = blobConstructor();
        return BlobCtor !== undefined && value instanceof BlobCtor;
      },
      encode(value: unknown): unknown {
        const blob = value as BlobLike;
        const FileCtor = fileConstructor();
        const isFile = FileCtor !== undefined && value instanceof FileCtor;
        const encoded: Record<string, unknown> = {
          kind: isFile ? 'File' : 'Blob',
          opaque: true,
          reason: 'byte payload requires async reads; only sync metadata is captured',
          size: typeof blob.size === 'number' ? blob.size : 0,
          type: typeof blob.type === 'string' ? blob.type : '',
        };
        if (isFile) {
          encoded.name = typeof blob.name === 'string' ? blob.name : 'file';
          encoded.lastModified = typeof blob.lastModified === 'number' ? blob.lastModified : 0;
        }
        return encoded;
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string; size?: unknown; type?: unknown; name?: unknown; lastModified?: unknown };
        if (d === null || typeof d !== 'object' || (d.kind !== 'Blob' && d.kind !== 'File')) {
          return { $unknownCodecPayload: data };
        }
        const type = typeof d.type === 'string' ? d.type : '';
        const FileCtor = fileConstructor();
        if (d.kind === 'File' && FileCtor !== undefined) {
          try {
            return new FileCtor([], typeof d.name === 'string' ? d.name : 'file', {
              type,
              lastModified: typeof d.lastModified === 'number' ? d.lastModified : 0,
            });
          } catch {
            // fall through to a plain Blob revival
          }
        }
        const BlobCtor = blobConstructor();
        if (BlobCtor !== undefined) return new BlobCtor([], { type });
        return { $blobOpaque: { size: d.size, type, name: d.name } };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
