import type { Codec, Module } from '../../types.js';

interface FnShape {
  name?: string;
  length?: number;
  prototype?: unknown;
}

function safeRead<T>(read: () => T, fallback: T): T {
  try {
    return read();
  } catch {
    return fallback; // proxies and exotic exotic objects can trap any access
  }
}

const m: Module = {
  id: 'codec-fn-metadata',
  name: 'Function Metadata Codec',
  category: 'codecs',
  description: 'Records every function flavour — arrows, classes, async, generators, bound functions — with name, arity, and kind flags, reviving type-faithful stubs.',
  keywords: ['function', 'arrow', 'generator', 'bound', 'codec', 'serialization'],
  features: [
    { id: 'codec-fn-metadata:async-generator-detect', name: 'Async/generator detection', description: 'Constructor identity (AsyncFunction, GeneratorFunction, AsyncGeneratorFunction) distinguishes async, generator, and async-generator functions.', kind: 'codec' },
    { id: 'codec-fn-metadata:arrow-detect', name: 'Arrow detection', description: 'Arrow functions are identified by their missing `prototype` property and revived as real arrow stubs, not function(){} stand-ins.', kind: 'codec' },
    { id: 'codec-fn-metadata:bound-marking', name: 'Bound marking', description: 'Bound functions (name starting with "bound ") are marked, and their remaining arity (original length minus bound arguments) is captured.', kind: 'codec' },
    { id: 'codec-fn-metadata:arity-capture', name: 'Arity capture', description: 'The declared length (pre-rest-parameter count, per ECMAScript length semantics) is recorded and re-defined on the revived stub.', kind: 'codec' },
  ],
  register(ctx) {
    const codec: Codec = {
      id: 'codec-fn-metadata',
      name: 'Function Metadata Codec',
      detect(value: unknown): boolean {
        return typeof value === 'function';
      },
      encode(value: unknown): unknown {
        const fn = value as FnShape & Function;
        const name = safeRead(() => fn.name, '');
        const length = safeRead(() => fn.length, 0);
        const prototypeType = safeRead(() => typeof fn.prototype, 'undefined');
        const arrow = prototypeType === 'undefined';
        const ctorKind = safeRead(() => {
          const c = (fn as object).constructor;
          return typeof c === 'function' ? (c.name || 'Function') : 'Function';
        }, 'Function');
        const isClass = !arrow && safeRead(() => {
          const p = fn.prototype;
          return typeof p === 'object' && p !== null && (p as object).constructor === fn;
        }, false);
        return {
          kind: 'function',
          name: name.length > 0 ? name : 'anonymous',
          arity: typeof length === 'number' && length >= 0 ? length : 0,
          arrow,
          isClass,
          async: ctorKind === 'AsyncFunction' || ctorKind === 'AsyncGeneratorFunction',
          generator: ctorKind === 'GeneratorFunction' || ctorKind === 'AsyncGeneratorFunction',
          asyncGenerator: ctorKind === 'AsyncGeneratorFunction',
          bound: name.startsWith('bound '),
          ctorKind,
        };
      },
      decode(data: unknown): unknown {
        const d = data as {
          kind?: string; name?: unknown; arity?: unknown; arrow?: boolean;
          isClass?: boolean; async?: boolean; generator?: boolean; asyncGenerator?: boolean;
        };
        if (d === null || typeof d !== 'object' || d.kind !== 'function') {
          return { $unknownCodecPayload: data };
        }
        let stub: Function;
        if (d.isClass === true) stub = class {};
        else if (d.asyncGenerator === true) stub = async function* stubGen() { yield undefined; };
        else if (d.generator === true) stub = function* stubGen() { yield undefined; };
        else if (d.async === true) stub = async function stubAsync() { return undefined; };
        else if (d.arrow === true) stub = () => undefined;
        else stub = function stubRegular() { return undefined; };
        Object.defineProperty(stub, 'name', {
          value: typeof d.name === 'string' && d.name.length > 0 ? d.name : 'anonymous',
          configurable: true,
        });
        Object.defineProperty(stub, 'length', {
          value: typeof d.arity === 'number' && d.arity >= 0 ? d.arity : 0,
          configurable: true,
        });
        return stub;
      },
    };
    ctx.registerCodec(codec);
  },
};

export default m;
