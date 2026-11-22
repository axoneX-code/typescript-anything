import type { Corpus, Module, Rng } from '../../types.js';

/**
 * fuzz-prototype-pollution — the three spellings of __proto__ and their three
 * different semantics (literal key sets the prototype, computed key and
 * JSON.parse define an own property, later bracket assignment hits the setter),
 * merge-shaped payloads whose naive walk pollutes the target, null-prototype
 * objects with no inherited methods, and constructor chains carrying inherited
 * fields. Shared built-in prototypes are never touched — pollution stays
 * per-instance so the fuzzing process itself stays clean.
 */

const protoPayloadsCorpus: Corpus = {
  id: 'fuzz-prototype-pollution:proto-payloads',
  name: 'Proto spelling traps',
  category: 'security',
  description: '__proto__ as a literal key (sets the chain), as a computed key (own property), and via defineProperty — three spellings, three semantics.',
  generate(rng: Rng): unknown {
    const v = rng.int(1, 99);
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // Literal __proto__ key: this instance's chain now exposes `polluted`.
      const o: Record<string, unknown> = { __proto__: { polluted: true, v } };
      return { object: o, ownKeys: Object.keys(o), seesPolluted: o['polluted'] === true };
    }
    if (mode === 1) {
      // defineProperty bypasses the setter entirely: an own data property.
      const o: Record<string, unknown> = {};
      Object.defineProperty(o, '__proto__', { value: { polluted: true, v }, enumerable: rng.bool() });
      return {
        object: o,
        ownKeys: Object.keys(o),
        hasOwnProtoKey: Object.prototype.hasOwnProperty.call(o, '__proto__'),
        chainPolluted: o['polluted'] === true,
      };
    }
    // Later bracket assignment hits the prototype setter and really does set the chain.
    const viaAssign: Record<string, unknown> = {};
    viaAssign['__proto__'] = { polluted: true, v };
    return {
      viaAssign,
      assignPollutesChain: viaAssign['polluted'] === true,
      assignOwnKeys: Object.keys(viaAssign),
      literalComputedOwnKeys: Object.keys({ ['__proto__']: { polluted: true, v } }),
    };
  },
};

const mergeCorpus: Corpus = {
  id: 'fuzz-prototype-pollution:merge-shapes',
  name: 'Merge payloads',
  category: 'security',
  description: 'target/source pairs where the source owns __proto__ or nested constructor.prototype, plus dot-path shapes from real incident reports.',
  generate(rng: Rng): unknown {
    const v = rng.int(1, 99);
    const mode = rng.int(0, 2);
    if (mode === 0) {
      // JSON.parse defines __proto__ as an OWN key — a naive merge copying own keys by
      // assignment re-triggers the setter on the target and pollutes it.
      const source = JSON.parse(`{"__proto__":{"polluted":true,"v":${v}}}`) as Record<string, unknown>;
      const target: Record<string, unknown> = { keep: rng.int(0, 9) };
      return { target, source, sourceOwnKeys: Object.keys(source) };
    }
    if (mode === 1) {
      // Nested constructor.prototype: inert under JSON.parse, live under reflective merges.
      const source = JSON.parse(`{"a":{"constructor":{"prototype":{"leaked":${v}}}}}`) as Record<string, unknown>;
      return { target: {}, source, sourceOwnKeys: Object.keys(source) };
    }
    // Dot-path payload shapes from real CVEs: deep-setters that split on "." walk into the prototype.
    const dotPath = rng.pick([
      '__proto__.polluted', 'constructor.prototype.polluted', '__proto__.a.b',
      'prototype.x', '__proto__.toString', 'constructor.prototype.name',
    ] as const);
    return { dotPath, value: rng.bool(), note: 'deep-set implementations that walk object boundaries on "." pollute the shared prototype' };
  },
};

const defensiveCorpus: Corpus = {
  id: 'fuzz-prototype-pollution:defensive',
  name: 'Null-proto and constructor chains',
  category: 'security',
  description: 'Object.create(null) objects without inherited methods (String coercion recorded), and instances whose prototype carries inherited fields.',
  generate(rng: Rng): unknown {
    if (rng.bool()) {
      // Null-prototype object: no toString, no hasOwnProperty — coercion throws.
      const o: Record<string, unknown> = Object.create(null);
      o['a'] = rng.int(1, 9);
      o['length'] = rng.pick([0, 1, 2, 5] as const);
      const coerced = (() => {
        try {
          return String(o);
        } catch (err) {
          return (err as Error).name; // "TypeError" on every conforming engine
        }
      })();
      return { object: o, hasOwnToString: 'toString' in o, coerced };
    }
    // A local constructor whose prototype carries inherited fields: instanceof is true, ownKeys stays clean.
    const proto = { leaked: rng.int(0, 99), tag: rng.string(2) };
    class Carrier {
      own: number;
      constructor() {
        this.own = rng.int(0, 9);
      }
    }
    Object.setPrototypeOf(Carrier.prototype, proto);
    const inst = new Carrier();
    return {
      object: inst,
      ownKeys: Object.keys(inst),
      inheritedLeaked: (inst as unknown as Record<string, unknown>)['leaked'],
      instanceOfCarrier: inst instanceof Carrier,
      protoIsCarrierProto: Object.getPrototypeOf(inst) === Carrier.prototype,
    };
  },
};

const m: Module = {
  id: 'fuzz-prototype-pollution',
  name: 'Prototype Pollution Fuzzer',
  category: 'fuzz',
  description: '__proto__ spelling traps, merge-shaped pollution payloads, null-prototype objects, and constructor chains — all per-instance, never touching shared prototypes.',
  keywords: ['prototype-pollution', 'security', 'merge', 'proto', 'fuzz'],
  features: [
    { id: 'fuzz-prototype-pollution:proto-payload', name: 'Proto payload spellings', description: 'Literal, computed, and defineProperty __proto__ shapes with live own-versus-chain verdicts.', kind: 'corpus' },
    { id: 'fuzz-prototype-pollution:create-null', name: 'Object.create(null)', description: 'Null-prototype objects whose String coercion throws and which lack inherited methods.', kind: 'corpus' },
    { id: 'fuzz-prototype-pollution:merge-shapes', name: 'Merge shapes', description: 'target/source pairs and dot-path payloads that pollute naive deep-merge implementations.', kind: 'corpus' },
    { id: 'fuzz-prototype-pollution:ctor-prototype', name: 'Constructor prototype', description: 'Instances with inherited fields through a local constructor chain, with instanceof verdicts.', kind: 'corpus' },
  ],
  register(ctx) {
    ctx.registerCorpus(protoPayloadsCorpus);
    ctx.registerCorpus(mergeCorpus);
    ctx.registerCorpus(defensiveCorpus);
  },
};

export default m;
