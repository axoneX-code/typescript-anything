import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-error-subclasses — throw exotic error subclasses. Deep prototype
 * chains, ES2022 cause chains (including a self-referential cycle and
 * non-error causes), name shapes that lie about the constructor, and
 * frozen/sealed instances that resist message patching. The corpus emits
 * a wrapper describing the shape plus the live instance under `error`,
 * ready for a unit under test to actually throw it.
 */

class BaseTaError extends Error {
  readonly code: string;
  constructor(message: string, code: string) {
    super(message);
    this.name = 'BaseTaError';
    this.code = code;
  }
}

class WrappedTaError extends BaseTaError {
  constructor(message: string, code: string) {
    super(message, code);
    this.name = 'WrappedTaError';
  }
}

class TaggedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TaggedError';
    (this as { tag?: string }).tag = 'exotic';
  }
}

const CAUSES = ['disk on fire', 'upstream lied', 'operator pressed the red button'] as const;

function chainError(rng: Rng): Error {
  const depth = rng.int(2, 5);
  let cause: Error | string = rng.pick(CAUSES);
  for (let i = 0; i < depth; i++) {
    const err = i === depth - 1 ? new BaseTaError(`L${i}: root`, 'E_ROOT') : new WrappedTaError(`L${i}: intermediate`, 'E_MID');
    err.cause = cause;
    cause = err;
  }
  return cause as Error;
}

const subclassCorpus: Corpus = {
  id: 'fuzz-error-subclasses:subclasses',
  name: 'Exotic subclasses',
  category: 'errors',
  description: 'Depth-2 prototype chains, Symbol.toStringTag dress-ups, and constructors whose own name disagrees with the class name.',
  generate(rng: Rng): unknown {
    const kind = rng.int(0, 2);
    let error: Error;
    if (kind === 0) error = new WrappedTaError(`wrapped failure ${rng.int(1, 99)}`, 'E_WRAPPED');
    else if (kind === 1) error = new TaggedError(`tagged failure ${rng.int(1, 99)}`);
    else {
      error = new BaseTaError(`base failure ${rng.int(1, 99)}`, 'E_BASE');
      Object.defineProperty(error, Symbol.toStringTag, { value: 'TotallyNotAnError', configurable: true });
    }
    return {
      kind: 'subclass', name: error.name, message: error.message,
      protoDepth: kind === 0 ? 3 : kind === 1 ? 2 : 2,
      instanceofError: error instanceof Error,
      toStringTag: kind === 2 ? 'TotallyNotAnError' : undefined,
      error,
    };
  },
};

const causeCorpus: Corpus = {
  id: 'fuzz-error-subclasses:cause-chains',
  name: 'Cause chains',
  category: 'errors',
  description: 'ES2022 cause chains two to five deep, non-error causes (plain strings and {code} objects), and one self-referential cycle.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 2);
    if (mode === 0) {
      const top = chainError(rng);
      let depth = 0;
      for (let c: unknown = top.cause; c !== undefined; c = (c as { cause?: unknown }).cause) depth++;
      return { kind: 'cause-chain', name: top.name, message: top.message, causeDepth: depth, cycle: false, error: top };
    }
    if (mode === 1) {
      const err = new BaseTaError(`failed with ${rng.int(1, 99)} retries`, 'E_RETRY');
      err.cause = rng.bool() ? 'the string spoke to me' : { code: 'E_STRANGE', retryable: rng.bool() };
      return { kind: 'cause-nonerror', name: err.name, message: err.message, causeIsError: false, error: err };
    }
    const err = new BaseTaError('I am my own root cause', 'E_CYCLE');
    err.cause = err; // self-referential cycle — serializers must handle it, not crash
    return { kind: 'cause-cycle', name: err.name, message: err.message, cycle: true, error: err };
  },
};

const shapeCorpus: Corpus = {
  id: 'fuzz-error-subclasses:name-shapes',
  name: 'Name shapes and frozen instances',
  category: 'errors',
  description: 'Instance names shadowing the prototype, numeric and empty names, alternating getter reads, and frozen/sealed instances.',
  generate(rng: Rng): unknown {
    const mode = rng.int(0, 3);
    const err = new BaseTaError(`shape failure ${rng.int(1, 99)}`, 'E_SHAPE');
    if (mode === 0) {
      Object.defineProperty(err, 'name', { value: rng.pick(['', 'x', '418', 'I\u2019m a teapot']), configurable: true, writable: true });
    } else if (mode === 1) {
      let reads = 0;
      Object.defineProperty(err, 'name', { get: () => (reads++ % 2 === 0 ? 'FirstRead' : 'SecondRead'), configurable: true });
    } else if (mode === 2) {
      Object.defineProperty(err, 'name', { value: 42, configurable: true, writable: true }); // numeric name
    } else {
      Object.defineProperty(err, 'message', { value: 'frozen message — patch me if you can', configurable: true, writable: false });
      if (rng.bool()) Object.freeze(err);
      else Object.seal(err);
    }
    const frozen = Object.isFrozen(err);
    return {
      kind: mode === 3 ? 'frozen-instance' : 'name-shape',
      name: typeof err.name === 'string' ? err.name : String(err.name),
      nameType: typeof err.name,
      alternating: mode === 1,
      frozen,
      sealed: Object.isSealed(err),
      nonExtensible: !Object.isExtensible(err),
      error: err,
    };
  },
};

const m: Module = {
  id: 'fuzz-error-subclasses',
  name: 'Error Subclasses Fuzzer',
  category: 'fuzz',
  description: 'Exotic error subclasses to throw — deep prototype chains, ES2022 cause chains with cycles, name shapes that lie, and frozen instances that resist patching.',
  keywords: ['error', 'subclass', 'cause', 'frozen', 'prototype', 'fuzz'],
  features: [
    { id: 'fuzz-error-subclasses:subclass-shapes', name: 'Subclass shapes', description: 'Depth-2/3 prototype chains and Symbol.toStringTag dress-ups whose toStringTag disagrees with instanceof.', kind: 'corpus' },
    { id: 'fuzz-error-subclasses:cause-chains', name: 'Cause chains', description: 'ES2022 cause links 2-5 deep, non-error causes, and a self-referential cause cycle for cycle-safe serialization.', kind: 'corpus' },
    { id: 'fuzz-error-subclasses:name-shapes', name: 'Name shapes', description: 'Instance names shadowing the prototype, numeric/empty names, and getters whose value alternates between reads.', kind: 'corpus' },
    { id: 'fuzz-error-subclasses:frozen-instances', name: 'Frozen instances', description: 'Frozen and sealed errors with read-only messages, verified via isFrozen/isSealed at generation time.', kind: 'corpus' },
  ],
  register(ctx) {
    try {
      ctx.registerCorpus(subclassCorpus);
      ctx.registerCorpus(causeCorpus);
      ctx.registerCorpus(shapeCorpus);
    } catch (err) {
      ctx.log.warn(`fuzz-error-subclasses: registration skipped (${err instanceof Error ? err.message : String(err)})`);
    }
  },
};

export default m;
