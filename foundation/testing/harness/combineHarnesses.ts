import { AsyncDisposableStack } from './asyncDisposableStack'
import { createOverridesState } from './createOverridesState'
import {
  isCallable,
  isWrappableObject,
  wrapObjectMethodsInPlace,
  wrapOnce,
} from './helpers'
import { initializeHookRegistry } from './registerSetupHook'
import { runInSetupStore } from './setupStore'
import type {
  AnyHarness,
  CombinedDeps,
  CombinedResult,
  HarnessOverrides,
  HarnessResult,
  OmitDispose,
  SimplifyDeps,
} from './types'

const combinedHarnesses = Symbol('combinedHarnesses')

function flattenHarnesses(
  harnesses: readonly (AnyHarness & {
    readonly [combinedHarnesses]?: ReadonlySet<AnyHarness>
  })[]
): ReadonlySet<AnyHarness> {
  const flattenedHarnesses = new Set<AnyHarness>()
  for (const harness of harnesses) {
    const nestedHarnesses = harness[combinedHarnesses]
    if (nestedHarnesses === undefined) {
      flattenedHarnesses.add(harness)
    } else {
      for (const nestedHarness of nestedHarnesses) {
        flattenedHarnesses.add(nestedHarness)
      }
    }
  }
  return flattenedHarnesses
}

const wrap = (values: Record<string, unknown>): Record<string, unknown> => {
  const wrapped: Record<string, unknown> = { ...values }
  for (const [key, value] of Object.entries(wrapped)) {
    if (isCallable(value)) {
      wrapped[key] = wrapOnce(value)
    } else if (isWrappableObject(value)) {
      wrapObjectMethodsInPlace(value)
    }
  }
  return wrapped
}

// like wrap, but never mutates the caller's objects: object overrides are
// wrapped on a copy so frozen or reused override objects stay untouched
const wrapOverrides = (
  overrides: Record<string, unknown>
): Record<string, unknown> => {
  const wrapped: Record<string, unknown> = { ...overrides }
  for (const [key, value] of Object.entries(wrapped)) {
    if (isCallable(value)) {
      wrapped[key] = wrapOnce(value)
    } else if (isWrappableObject(value)) {
      // it's ok to copy value because we never expect it to be an object instance
      // overrides passed to the first harness always treated as partial override
      // of some of the methods in the target object
      const copy: Record<string, unknown> = { ...value }
      wrapObjectMethodsInPlace(copy)
      wrapped[key] = copy
    }
  }
  return wrapped
}

/**
 * Use to compose multiple harnesses into a single harness.
 *
 * @see [Testing harness guide](../docs/testing-harness.md) for usage and examples.
 */
export function combineHarnesses<const Harnesses extends AnyHarness[]>(
  ...harnesses: Harnesses
) {
  type RawResult = Harnesses extends [
    infer First extends AnyHarness,
    ...infer Rest extends AnyHarness[],
  ]
    ? OmitDispose<HarnessResult<First>> & CombinedResult<Rest>
    : Record<never, never>
  type Overrides = HarnessOverrides<
    SimplifyDeps<CombinedDeps<Harnesses> & RawResult>
  >
  type Result = CombinedResult<Harnesses> & AsyncDisposable

  const flattenedHarnesses = flattenHarnesses(harnesses)

  const setup = async (overrides: Overrides = {}): Promise<Result> =>
    runInSetupStore(async () => {
      const stack = new AsyncDisposableStack()

      const registry = initializeHookRegistry()
      const overridesState = createOverridesState(wrapOverrides(overrides))
      const accumulated: Record<PropertyKey, unknown> = {}

      for (const harness of flattenedHarnesses) {
        const input = overridesState.apply(wrap(accumulated))
        registry.visit(input)

        // oxlint-disable typescript/consistent-type-assertions -- accumulated input and harness return are dynamically constructed
        const { [Symbol.asyncDispose]: disposer, ...result } = (await harness(
          input as never
        )) as Record<PropertyKey, unknown>
        // oxlint-enable typescript/consistent-type-assertions

        if (isCallable(disposer)) {
          stack.defer(disposer)
        }

        for (const [key, value] of Object.entries(input)) {
          accumulated[key] = value
        }
        for (const key of Reflect.ownKeys(result)) {
          accumulated[key] = result[key]
        }
      }

      const finalResult = {
        ...overridesState.apply(wrap(accumulated)),
        async [Symbol.asyncDispose]() {
          await stack[Symbol.asyncDispose]()
        },
      }
      registry.visit(finalResult)

      // oxlint-disable-next-line typescript/consistent-type-assertions -- merged result is dynamically constructed from accumulated harness outputs
      return finalResult as unknown as Result
    })

  return Object.assign(setup, { [combinedHarnesses]: flattenedHarnesses })
}
