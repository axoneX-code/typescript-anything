import type { Codec, Module } from '../../types.js';

/**
 * codec-finalization — records FinalizationRegistry state. Registered targets
 * are weakly held and not enumerable, so an existing registry encodes as an
 * opaque presence marker plus a live sentinel probe (register → unregister
 * round-trip that proves the registry works and leaves it un-dirty). Decode
 * revives a fresh instrumented registry whose cleanup callback and unregister
 * wrapper record every (held value, token) pair that flows through it.
 */
const PROBE_HELD = '$ta-finalization-probe';

type RegistryCtor = new (cleanup: (heldValue: unknown) => void) => FinalizationRegistry<unknown>;

function registryCtor(): RegistryCtor | undefined {
  const ctor = (globalThis as Record<string, unknown>).FinalizationRegistry;
  return typeof ctor === 'function' ? (ctor as RegistryCtor) : undefined;
}

interface InstrumentedRegistry extends FinalizationRegistry<unknown> {
  received: Array<{ held: unknown; at: string }>;
  unregistered: Array<{ token: unknown; at: string }>;
}

const m: Module = {
  id: 'codec-finalization',
  name: 'Finalization Codec',
  category: 'codecs',
  description: 'Records FinalizationRegistry state honestly — presence plus a live sentinel probe — and revives a fresh instrumented registry that logs the held values and unregister tokens it observes after finalization runs.',
  keywords: ['finalizationregistry', 'weakref', 'gc', 'held-value', 'codec', 'serialization'],
  features: [
    { id: 'codec-finalization:registry-presence', name: 'Registry presence', description: 'FinalizationRegistry instances encode as opaque presence markers — registered targets are weakly held and not enumerable, and the encoding says so outright.', kind: 'codec' },
    { id: 'codec-finalization:sentinel-probe', name: 'Sentinel probe', description: 'Encode performs a register → unregister round-trip with a sentinel target, held value and token; the dirty flag records the transient state and always ends false (unregistered immediately).', kind: 'codec' },
    { id: 'codec-finalization:held-capture', name: 'Held capture', description: 'The revived registry records every (held value, unregister token) pair: the cleanup callback appends {held} and the instrumented unregister wrapper appends the token, both with timestamps.', kind: 'codec' },
    { id: 'codec-finalization:decode-stub', name: 'Decode stub', description: 'Decode always returns a fresh live FinalizationRegistry (original identity is not serializable); when the global is missing it degrades to an opaque marker.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-finalization',
      name: 'Finalization Codec',
      detect(value: unknown): boolean {
        const Ctor = registryCtor();
        return Ctor !== undefined && value instanceof Ctor;
      },
      encode(value: unknown): unknown {
        const registry = value as FinalizationRegistry<unknown>;
        let live = false;
        let dirty = false;
        try {
          const sentinelTarget = { $taFinalizationProbe: true };
          const sentinelToken = { $taFinalizationProbe: true };
          registry.register(sentinelTarget, PROBE_HELD, sentinelToken);
          dirty = true;
          registry.unregister(sentinelToken);
          dirty = false;
          live = true;
        } catch {
          live = false; // the registry is detached or its methods are trapped
          dirty = false;
        }
        return {
          kind: 'finalization-registry',
          present: true,
          opaque: true,
          live,
          dirty,
          probeHeld: PROBE_HELD,
          note: 'registered targets are weakly held and not enumerable; held values only surface when cleanup runs',
        };
      },
      decode(data: unknown): unknown {
        const d = data as { kind?: string };
        if (d === null || typeof d !== 'object' || d.kind !== 'finalization-registry') {
          return { $unknownCodecPayload: data };
        }
        const Ctor = registryCtor();
        if (Ctor === undefined) {
          return { $finalizationOpaque: { live: (d as { live?: unknown }).live === true } };
        }
        const received: Array<{ held: unknown; at: string }> = [];
        const unregistered: Array<{ token: unknown; at: string }> = [];
        const registry = new Ctor((held: unknown) => {
          received.push({ held, at: new Date().toISOString() });
        });
        const originalUnregister = registry.unregister.bind(registry);
        const instrumented = registry as InstrumentedRegistry;
        instrumented.unregister = (token: object): boolean => {
          unregistered.push({ token, at: new Date().toISOString() });
          return originalUnregister(token);
        };
        instrumented.received = received;
        instrumented.unregistered = unregistered;
        return instrumented;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
