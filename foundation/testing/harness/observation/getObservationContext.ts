import { isObservationContext } from './createObservationContext'
import type { ObservationContext } from './createObservationContext'

/** @internal */
export const observationContextSymbol = Symbol('observationContext')

/**
 * Use to obtain the observation context from a harness result or factory
 * `userDeps`. Returns `undefined` if no observation context is present.
 */
export function getObservationContext(
  value: unknown
): ObservationContext | undefined {
  if (
    value === null ||
    (typeof value !== 'object' && typeof value !== 'function')
  ) {
    return undefined
  }
  const context = Reflect.get(value, observationContextSymbol)
  return isObservationContext(context) ? context : undefined
}
