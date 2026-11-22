import { gzipSync } from 'node:zlib';
import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-gzip-bomb — compressed-input budget guards. The corpus emits real
 * gzip streams whose inflated size dwarfs their compressed size (flat,
 * nested, and multi-member bombs) plus corrupted streams that must be
 * refused. Every case carries a declared inflation budget, the measured
 * compression ratio, and the verdict a guard should reach, so ports of
 * decompression code can be replayed against the exact decision they
 * should make — refuse, not OOM.
 */

const BUDGETS: readonly number[] = [4_096, 16_384, 65_536, 1_048_576];
const MAX_RATIOS: readonly number[] = [10, 100, 1_000];
const SHAPES = ['flat', 'nested', 'multi-member'] as const;
const REFUSALS = ['truncated', 'bad-magic', 'not-gzip'] as const;

/** Highly compressible payloads — the filler inside every bomb. */
function filler(rng: Rng, len: number): Buffer {
  const mode = rng.int(0, 2);
  if (mode === 0) return Buffer.alloc(len); // NUL bytes: maximal deflate run encoding
  if (mode === 1) {
    const unit = rng.pick(['a', 'ab', 'xyzzy', '0123456789']);
    return Buffer.from(unit.repeat(Math.ceil(len / unit.length)).slice(0, len), 'latin1');
  }
  return Buffer.from(rng.pick(['z', 'q', '7']).repeat(len), 'latin1');
}

function verdict(uncompressed: number, compressed: number, budgetBytes: number, maxRatio: number): { refuse: boolean; reason: string } {
  if (uncompressed > budgetBytes) {
    return { refuse: true, reason: `inflated ${uncompressed} B exceeds declared budget ${budgetBytes} B` };
  }
  const ratio = compressed > 0 ? uncompressed / compressed : Infinity;
  if (ratio > maxRatio) {
    return { refuse: true, reason: `amplification ${ratio.toFixed(0)}x exceeds maxRatio ${maxRatio}x` };
  }
  return { refuse: false, reason: `within budget (${uncompressed} B <= ${budgetBytes} B, ${ratio.toFixed(0)}x <= ${maxRatio}x)` };
}

const bombCorpus: Corpus = {
  id: 'fuzz-gzip-bomb:streams',
  name: 'Gzip bomb streams',
  category: 'compression',
  description: 'Real gzip streams — flat, nested, multi-member — with a declared inflation budget, measured ratio, and expected guard verdict.',
  generate(rng: Rng): unknown {
    const shape = rng.pick(SHAPES);
    const raw = filler(rng, rng.int(2_048, 65_536));
    const budgetBytes = rng.pick(BUDGETS);
    const maxRatio = rng.pick(MAX_RATIOS);
    let stream: Buffer;
    let depth = 1;
    let members = 1;
    if (shape === 'nested') {
      depth = rng.int(2, 3); // each layer inflates into another gzip stream
      stream = raw;
      for (let i = 0; i < depth; i++) stream = gzipSync(stream);
    } else if (shape === 'multi-member') {
      members = rng.int(2, 4);
      const parts: Buffer[] = [];
      const slice = Math.floor(raw.length / members);
      for (let i = 0; i < members; i++) {
        const chunk = i === members - 1 ? raw.subarray(slice * i) : raw.subarray(slice * i, slice * (i + 1));
        parts.push(gzipSync(chunk));
      }
      stream = Buffer.concat(parts);
    } else {
      stream = gzipSync(raw);
    }
    const { refuse, reason } = verdict(raw.length, stream.length, budgetBytes, maxRatio);
    return {
      shape, depth, members,
      compressedB64: stream.toString('base64'),
      compressedBytes: stream.length,
      uncompressedBytes: raw.length,
      ratio: Number((raw.length / Math.max(1, stream.length)).toFixed(2)),
      budgetBytes, maxRatio,
      magic: stream.subarray(0, 2).toString('hex'), // 1f8b for every healthy member
      refuse, reason,
    };
  },
};

const refusalCorpus: Corpus = {
  id: 'fuzz-gzip-bomb:refusals',
  name: 'Streams a guard must refuse',
  category: 'compression',
  description: 'Truncated members, destroyed magic bytes, and plain non-gzip bytes — every case expects refusal before any inflation attempt.',
  generate(rng: Rng): unknown {
    const mode = rng.pick(REFUSALS);
    const raw = filler(rng, rng.int(512, 4_096));
    const budgetBytes = rng.pick(BUDGETS);
    if (mode === 'not-gzip') {
      const text = rng.string(rng.int(16, 96));
      return {
        shape: mode, compressedB64: Buffer.from(text, 'utf8').toString('base64'), compressedBytes: Buffer.byteLength(text),
        uncompressedBytes: Buffer.byteLength(text), budgetBytes, refuse: true,
        reason: 'stream is not gzip at all (magic bytes absent) — refuse before reading',
      };
    }
    let stream = gzipSync(raw);
    if (mode === 'truncated') {
      const cut = rng.int(1, 8); // slice off CRC32 + ISIZE — inflate fails at the very end
      stream = stream.subarray(0, Math.max(1, stream.length - cut));
    } else {
      stream = Buffer.from(stream); // bad-magic: overwrite 1f 8b, keep a plausible length
      stream.writeUInt8(0x00, 0);
      stream.writeUInt8(0x00, 1);
    }
    return {
      shape: mode, compressedB64: stream.toString('base64'), compressedBytes: stream.length,
      uncompressedBytes: raw.length, budgetBytes, refuse: true,
      reason: mode === 'truncated'
        ? 'member truncated (CRC/ISIZE stripped) — refuse rather than stream-partial'
        : 'magic bytes are not 1f8b — refuse before any header trust',
    };
  },
};

const m: Module = {
  id: 'fuzz-gzip-bomb',
  name: 'Gzip Bomb Fuzzer',
  category: 'fuzz',
  description: 'Generates real gzip bomb streams (flat, nested, multi-member) and corrupted look-alikes, each with a declared inflation budget, measured ratio, and the refusal verdict a budget guard must reproduce.',
  keywords: ['gzip', 'bomb', 'zip-bomb', 'deflate', 'budget', 'decompression', 'fuzz'],
  features: [
    { id: 'fuzz-gzip-bomb:bomb-shapes', name: 'Bomb shapes', description: 'Flat, depth-2/3 nested, and multi-member gzip bombs built with real zlib streams, not byte sketches.', kind: 'corpus' },
    { id: 'fuzz-gzip-bomb:budget-metadata', name: 'Budget metadata', description: 'Every case declares an inflation budget (4 KB..1 MB) the downstream guard is expected to enforce.', kind: 'corpus' },
    { id: 'fuzz-gzip-bomb:ratio-check', name: 'Ratio check', description: 'Measured compressed/uncompressed amplification ratio per case, compared against a declared maxRatio.', kind: 'corpus' },
    { id: 'fuzz-gzip-bomb:refuse-verdict', name: 'Refuse verdict', description: 'Each case precomputes refuse/accept with a human-readable reason — truncated, bad-magic, over-budget, or over-ratio.', kind: 'detector' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(bombCorpus);
      ctx.registerCorpus(refusalCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-gzip-bomb: registration skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
