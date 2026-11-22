import type { Codec, Module } from '../../types.js';

const ARGUMENTS_TAG = '[object Arguments]';

function isArguments(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Object.prototype.toString.call(value) === ARGUMENTS_TAG;
}

const m: Module = {
  id: 'codec-arguments-object',
  name: 'Arguments Object Codec',
  category: 'codecs',
  description: 'Records legacy `arguments` objects (length, indexed elements, sloppy-mode callee) and revives them as plain array-like objects that stay spreadable after replay.',
  keywords: ['arguments', 'array-like', 'callee', 'codec', 'serialization'],
  features: [
    { id: 'codec-arguments-object:arguments-shape', name: 'Arguments shape', description: 'Detects values carrying the [object Arguments] toString tag and records the length plus every indexed element.', kind: 'codec' },
    { id: 'codec-arguments-object:indexed-revive', name: 'Indexed revival', description: 'Decoded values are plain objects with String(index) keys 0..n-1 mirroring the original arguments indexing.', kind: 'codec' },
    { id: 'codec-arguments-object:length-capture', name: 'Length capture', description: 'The non-enumerable own `length` property is captured explicitly because plain key scans miss it.', kind: 'codec' },
    { id: 'codec-arguments-object:spreadable-convert', name: 'Spreadable conversion', description: 'Revived arguments get a non-enumerable @@iterator generator so spread ([...args]) and for..of keep working after replay.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-arguments-object',
      name: 'Arguments Object Codec',
      detect(value: unknown): boolean {
        return isArguments(value);
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const args = value as unknown as Record<PropertyKey, unknown> & { length: unknown };
        const length = typeof args.length === 'number' ? args.length : 0;
        const items: unknown[] = [];
        for (let i = 0; i < length; i++) items.push(encodeValue(args[i]));
        const encoded: Record<string, unknown> = { kind: 'arguments', length, items };
        // Sloppy-mode arguments expose `callee`; strict-mode access throws a
        // TypeError (poisoned pill), so probe defensively and record presence.
        try {
          const callee = (args as { callee?: unknown }).callee;
          encoded.calleePresent = typeof callee === 'function';
          if (typeof callee === 'function') encoded.callee = encodeValue(callee);
        } catch {
          encoded.calleePresent = false; // strict-mode arguments: callee is inaccessible
        }
        return encoded;
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; length?: unknown; items?: unknown; callee?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'arguments' || !Array.isArray(d.items)) {
          return { $unknownCodecPayload: data };
        }
        const items = d.items as unknown[];
        const revived: Record<string, unknown> = {};
        items.forEach((item, i) => { revived[String(i)] = decodeValue(item); });
        revived.length = typeof d.length === 'number' ? d.length : items.length;
        if (d.callee !== undefined) revived.callee = decodeValue(d.callee);
        Object.defineProperty(revived, Symbol.iterator, {
          value: function* spreadIterator(this: Record<string, unknown>): Generator<unknown, void, unknown> {
            const count = typeof this.length === 'number' ? this.length : 0;
            for (let i = 0; i < count; i++) yield this[String(i)];
          },
          enumerable: false,
          writable: true,
          configurable: true,
        });
        return revived;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
