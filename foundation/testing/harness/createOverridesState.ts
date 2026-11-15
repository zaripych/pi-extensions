import { isCallable, isWrappableObject } from './helpers'

/**
 * Merges override values into accumulated harness results. Function and
 * primitive overrides always take priority over what harnesses return.
 * Object overrides are partial behavior changes: spread into the accumulated
 * instance once, or returned as-is when no harness has produced the key yet.
 * Wrapping is the caller's responsibility (see `wrap`).
 *
 * @internal
 */
export function createOverridesState(overrides: Record<string, unknown>) {
  const objectOverrides: Record<string, Record<string, unknown>> = {}
  const otherOverrides: Record<PropertyKey, unknown> = {}

  for (const [key, value] of Object.entries(overrides)) {
    if (isWrappableObject(value)) {
      objectOverrides[key] = value
    } else {
      otherOverrides[key] = value
    }
  }

  // returns the object override for `key` and deletes it, so it merges into
  // the first wrappable instance only
  const consumeObjectOverride = (
    key: string
  ): Record<string, unknown> | undefined => {
    const override = objectOverrides[key]
    delete objectOverrides[key]
    return override
  }

  const apply = (
    accumulated: Record<string, unknown>
  ): Record<PropertyKey, unknown> => {
    const input: Record<PropertyKey, unknown> = { ...accumulated }

    for (const key of Object.keys(objectOverrides)) {
      const override = objectOverrides[key]
      const target = input[key]
      // the override itself stands in for a not-yet-produced instance
      if (target === override) continue
      if (isWrappableObject(target)) {
        const consumed = consumeObjectOverride(key)
        if (consumed !== undefined) Object.assign(target, consumed)
      } else if (!isCallable(target)) {
        input[key] = override
      }
    }

    for (const key of Reflect.ownKeys(otherOverrides)) {
      input[key] = otherOverrides[key]
    }

    return input
  }

  return { apply }
}
