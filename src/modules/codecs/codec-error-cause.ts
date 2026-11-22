import type { Codec, Module } from '../../types.js';

const m: Module = {
  id: 'codec-error-cause',
  name: 'Error Cause Codec',
  category: 'codecs',
  description: 'Records Errors with nested cause chains, AggregateError payloads, subclass names, and extra own properties; non-Error thrown values ride along inside the cause chain.',
  keywords: ['error', 'cause', 'aggregateerror', 'codec', 'serialization'],
  features: [
    { id: 'codec-error-cause:cause-chains', name: 'Cause chains', description: 'err.cause is encoded recursively, so arbitrary nesting (Error→Error→string) survives as a chain of codec markers, one level per link.', kind: 'codec' },
    { id: 'codec-error-cause:aggregate-errors', name: 'AggregateError payloads', description: 'AggregateError.errors arrays are captured element-by-element so failed-parallelism shapes (Promise.allSettled-style) replay intact.', kind: 'codec' },
    { id: 'codec-error-cause:subclass-names', name: 'Subclass names', description: 'Standard subclass names (TypeError, RangeError, …) revive as the real builtin class; custom subclass names are restored as the name property.', kind: 'codec' },
    { id: 'codec-error-cause:nonerror-throw', name: 'Non-Error throws', description: 'Causes that are strings, plain objects, or numbers (classic non-Error throw sites) are preserved as first-class encoded values, not coerced to messages.', kind: 'codec' },
  ],
  register(ctx) {
    /** Revive with the real builtin class when the recorded name is a standard error type. */
    function reviveErrorClass(name: string, message: string, errors: unknown[] | undefined): Error {
      switch (name) {
        case 'TypeError': return new TypeError(message);
        case 'RangeError': return new RangeError(message);
        case 'EvalError': return new EvalError(message);
        case 'SyntaxError': return new SyntaxError(message);
        case 'ReferenceError': return new ReferenceError(message);
        case 'URIError': return new URIError(message);
        case 'AggregateError':
          if (typeof AggregateError !== 'undefined' && errors !== undefined) {
            return new AggregateError(errors, message);
          }
          return new Error(message);
        default: {
          const err = new Error(message);
          err.name = name; // custom subclass name
          return err;
        }
      }
    }
    const codec: Codec = {
      id: 'codec-error-cause',
      name: 'Error Cause Codec',
      detect(value: unknown): boolean {
        return value instanceof Error;
      },
      encode(value: unknown, encodeValue: (v: unknown) => unknown): unknown {
        const err = value as Error & { cause?: unknown; errors?: unknown };
        const encoded: Record<string, unknown> = {
          kind: 'error',
          name: typeof err.name === 'string' && err.name.length > 0 ? err.name : 'Error',
          message: typeof err.message === 'string' ? err.message : String(err.message ?? ''),
          hasStack: typeof err.stack === 'string',
        };
        if (err.cause !== undefined) encoded.cause = encodeValue(err.cause); // nested: may itself be an Error chain
        if (Array.isArray(err.errors)) encoded.errors = err.errors.map((e) => encodeValue(e)); // AggregateError
        const extras: Record<string, unknown> = {};
        for (const key of Object.keys(err)) {
          if (key === 'name' || key === 'message' || key === 'stack' || key === 'cause' || key === 'errors') continue;
          try {
            extras[key] = encodeValue((err as unknown as Record<string, unknown>)[key]);
          } catch {
            extras[key] = { $getterThrew: true };
          }
        }
        if (Object.keys(extras).length > 0) encoded.ownProps = extras;
        return encoded;
      },
      decode(data: unknown, decodeValue: (v: unknown) => unknown): unknown {
        const d = data as {
          kind?: string; name?: unknown; message?: unknown; cause?: unknown;
          errors?: unknown; ownProps?: unknown;
        };
        if (d === null || typeof d !== 'object' || d.kind !== 'error') {
          return { $unknownCodecPayload: data };
        }
        const message = typeof d.message === 'string' ? d.message : '';
        const decodedErrors = Array.isArray(d.errors)
          ? (d.errors as unknown[]).map((e) => decodeValue(e))
          : undefined;
        const revived = reviveErrorClass(
          typeof d.name === 'string' && d.name.length > 0 ? d.name : 'Error',
          message,
          decodedErrors,
        );
        if (typeof d.name === 'string' && d.name.length > 0) {
          (revived as Error & { name: string }).name = d.name;
        }
        if (d.cause !== undefined) {
          (revived as Error & { cause?: unknown }).cause = decodeValue(d.cause);
        }
        if (d.ownProps !== null && typeof d.ownProps === 'object') {
          for (const [k, v] of Object.entries(d.ownProps as Record<string, unknown>)) {
            (revived as unknown as Record<string, unknown>)[k] = decodeValue(v);
          }
        }
        return revived;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
