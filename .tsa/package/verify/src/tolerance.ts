/**
 * Float-only relative tolerance, mirroring rust-anything src/tolerance.rs:
 *   near(e, a, t) = |e - a| <= t * max(|e|, |a|, 1)
 * Integers, strings, structure, key sets and lengths are NEVER tolerated.
 * There is no "3 vs 3.0" escape in JS (3.0 === 3), so that case cannot arise.
 */

export function validateTolerance(t: number): void {
  if (!(t >= 0) || t >= 1 || Number.isNaN(t)) {
    throw new Error(`invalid float tolerance ${t}: must satisfy 0 <= t < 1`);
  }
}

export function near(expected: number, actual: number, tol: number): boolean {
  const scale = Math.max(Math.abs(expected), Math.abs(actual), 1);
  return Math.abs(expected - actual) <= tol * scale;
}
