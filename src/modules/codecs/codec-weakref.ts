import type { Codec, Module } from '../../types.js';

function typeTag(v: unknown): string {
  if (v === null) return 'null';
  if (typeof v !== 'object' && typeof v !== 'function') return typeof v;
  const ctor = (v as { constructor?: { name?: unknown } }).constructor;
  const name = typeof ctor === 'function' && typeof ctor.name === 'string' ? ctor.name : 'anonymous';
  return `${typeof v}:${name}`;
}

const m: Module = {
  id: 'codec-weakref',
  name: 'Weak Collections Codec',
  category: 'codecs',
  description: 'Records WeakMap/WeakSet/WeakRef as presence markers with honest limitations: weak keys cannot be enumerated, so only existence and a deref target tag are captured.',
  keywords: ['weakmap', 'weakset', 'weakref', 'codec', 'serialization'],
  features: [
    { id: 'codec-weakref:weak-presence', name: 'Weak presence', description: 'WeakMap/WeakSet instances encode as { present: true } — the type survives replay even though no membership can be read without strong references.', kind: 'codec' },
    { id: 'codec-weakref:weakref-target', name: 'WeakRef target tag', description: 'WeakRef.deref() is probed safely: a live target records a type:constructor tag, a dead one records "dead", so liveness drift between record and replay is visible.', kind: 'codec' },
    { id: 'codec-weakref:not-enumerable-honest', name: 'Honest non-enumerability', description: 'The encoding states outright that weak keys are not enumerable and GC timing is non-deterministic — no fake key inventories are recorded.', kind: 'codec' },
    { id: 'codec-weakref:revive-as-empty', name: 'Revive as empty', description: 'Decoding produces fresh empty WeakMap/WeakSet instances and a fresh WeakRef (to a dummy target), because target identity is fundamentally not serializable.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-weakref',
      name: 'Weak Collections Codec',
      detect(value: unknown): boolean {
        return value instanceof WeakMap || value instanceof WeakSet || value instanceof WeakRef;
      },
      encode(value: unknown): unknown {
        if (value instanceof WeakRef) {
          let target: unknown;
          try {
            target = (value as WeakRef<object>).deref();
          } catch {
            target = null; // exotic subclassed WeakRefs can trap deref
          }
          return {
            kind: 'WeakRef',
            opaque: true,
            target: target === undefined ? 'dead' : typeTag(target),
          };
        }
        if (value instanceof WeakMap) {
          return { kind: 'WeakMap', present: true, opaque: true, note: 'weak keys are not enumerable; membership not recorded' };
        }
        return { kind: 'WeakSet', present: true, opaque: true, note: 'weak members are not enumerable; membership not recorded' };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string };
        if (d === null || typeof d !== 'object') return { $unknownCodecPayload: data };
        if (d.kind === 'WeakMap') return new WeakMap();
        if (d.kind === 'WeakSet') return new WeakSet();
        if (d.kind === 'WeakRef') {
          if (typeof WeakRef === 'function') return new WeakRef<object>({}); // dummy target: identity is not restorable
          return { $weakOpaque: true };
        }
        return { $unknownCodecPayload: data };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
