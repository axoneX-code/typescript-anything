import type { Rng } from './types.js';

/** Deterministic mulberry32 PRNG — same seed, same adversarial inputs, everywhere. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rng = next as Rng;
  rng.int = (min, max) => min + Math.floor(next() * (max - min + 1));
  rng.pick = (items) => items[Math.floor(next() * items.length)]!;
  rng.bool = () => next() < 0.5;
  rng.float = (min, max) => min + next() * (max - min);
  rng.string = (length) => {
    const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-./\\\'"`!@#$%^&*()[]{}<>:;,?~+=';
    let s = '';
    for (let i = 0; i < length; i++) s += alphabet[Math.floor(next() * alphabet.length)];
    return s;
  };
  rng.hex = (bytes) => {
    let s = '';
    for (let i = 0; i < bytes * 2; i++) s += '0123456789abcdef'[Math.floor(next() * 16)];
    return s;
  };
  return rng;
}
