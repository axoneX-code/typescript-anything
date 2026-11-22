import type { Codec, Module } from '../../types.js';

/**
 * codec-abort-signal — records AbortSignal cooperative-cancellation state.
 * An aborted signal is fully observable (aborted flag + reason value); a
 * pending signal is not (its future abort cannot be serialized), so it is
 * recorded as an explicit pending stub rather than a faked cancel.
 */
const m: Module = {
  id: 'codec-abort-signal',
  name: 'Abort Signal Codec',
  category: 'codecs',
  description: 'Records AbortSignal state losslessly — the aborted flag plus the reason value encoded recursively — and revives aborted signals through the static AbortSignal.abort factory.',
  keywords: ['abortsignal', 'abortcontroller', 'cancellation', 'codec', 'serialization'],
  features: [
    { id: 'codec-abort-signal:aborted-state', name: 'Aborted state', description: 'The aborted flag is captured exactly; pending signals record aborted:false and never fake a cancelled state.', kind: 'codec' },
    { id: 'codec-abort-signal:reason-nested', name: 'Nested reason', description: 'Arbitrary reason values (DOMException, Error, string, object) are encoded recursively through the nested encodeValue callback.', kind: 'codec' },
    { id: 'codec-abort-signal:static-revive', name: 'Static revival', description: 'Aborted signals revive via the static AbortSignal.abort(reason) factory when available, with a controller.abort(reason) fallback for older runtimes.', kind: 'codec' },
    { id: 'codec-abort-signal:pending-stub', name: 'Pending stub', description: 'Non-aborted signals decode as fresh pending stub signals; an armed future abort cannot be recreated from JSON, and the encoding states that explicitly.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-abort-signal',
      name: 'Abort Signal Codec',
      detect(value: unknown): boolean {
        return typeof AbortSignal !== 'undefined' && value instanceof AbortSignal;
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const sig = value as AbortSignal;
        let aborted = false;
        let reason: unknown;
        try {
          // subclassed signals can trap the accessors — read defensively
          aborted = sig.aborted === true;
          reason = (sig as AbortSignal & { reason?: unknown }).reason;
        } catch {
          aborted = false;
          reason = undefined;
        }
        const payload: Record<string, unknown> = {
          kind: 'abort-signal',
          aborted,
          defaultReason: aborted && reason instanceof Error && reason.name === 'AbortError',
          reason: aborted ? encodeValue(reason) : undefined,
        };
        if (!aborted) {
          payload['note'] = 'pending signal: reason stays undefined until abort() fires; decode revives a fresh pending stub';
        }
        return payload;
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as { kind?: string; aborted?: unknown; reason?: unknown };
        if (d === null || typeof d !== 'object' || d.kind !== 'abort-signal') {
          return { $unknownCodecPayload: data };
        }
        const aborted = d.aborted === true;
        const reason = decodeValue(d.reason);
        if (aborted && typeof AbortSignal !== 'undefined' && typeof AbortSignal.abort === 'function') {
          try {
            return AbortSignal.abort(reason); // static stub: a fresh, statically-aborted signal
          } catch {
            // fall through to the controller stub below
          }
        }
        if (typeof AbortController !== 'undefined') {
          const ctl = new AbortController();
          if (aborted) ctl.abort(reason);
          return ctl.signal;
        }
        return { $abortSignalOpaque: { aborted, reason } };
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
