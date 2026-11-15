/**
 * Use on a function when declaring a dependency to omit static properties
 * from its type while preserving generic parameters. Returns the same function.
 */
export function preserveCallSignature<A extends unknown[], R>(
  fn: (...args: A) => R
): (...args: A) => R {
  return fn
}
