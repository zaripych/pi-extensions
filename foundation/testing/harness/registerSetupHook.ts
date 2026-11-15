import { isCallable, isWrappableObject } from './helpers'
import { createSetupSlot, getSetupStore } from './setupStore'
import type { Mock } from 'vitest'

type SetupHook = {
  visitMock: (params: { key: string; mock: Mock }) => Mock
}

type HookVisit = {
  /** hooks already applied to this value's lineage */
  appliedHooks: Set<SetupHook>
  /** current end of the chain; hooks registered later extend from here */
  output: Mock
}

/**
 * Runtime discriminator for the hook walk: every callable reaching
 * visitation is a vi.fn or an observation Proxy over one (upstream
 * wrapping guarantees it), so callability is all the check the Mock
 * contract needs.
 */
function isVisitableMock(value: unknown): value is Mock {
  return isCallable(value)
}

type HookRegistry = ReturnType<typeof createHookRegistry>

const hookRegistrySlot = createSetupSlot<HookRegistry>()

/**
 * Contributes a setup hook to the ongoing `await setup(...)` call:
 * registers it into the setup's shared registry immediately, so every mock
 * that flows through the setup afterwards passes through it.
 *
 * Advanced internal API. Register hooks inside a harness factory. Hooks run
 * synchronously in registration order. `visitMock({ key, mock })` returns
 * the mock to install for consumers.
 *
 * `visitMock` must be pure with respect to dependency data flow.
 *
 * @internal
 */
export function registerSetupHook(hook: SetupHook): void {
  if (getSetupStore() === undefined) {
    throw new Error(
      'registerSetupHook must be called inside a harness factory during a setup.'
    )
  }
  hookRegistrySlot.get(createHookRegistry).register([hook])
}

/**
 * Creates a hook registry: the list of installed hooks, the set of seen hook
 * registrations, and the cache of visited mocks. One registry instance is
 * shared by every harness and `configureDependencies` call within a single
 * `await setup(...)` call.
 *
 * @internal
 */
export function createHookRegistry() {
  const hooks: SetupHook[] = []
  const seenHookRegistrations = new Set<SetupHook>()
  const cache = new WeakMap<object, HookVisit>()

  const register = (registered: unknown) => {
    if (!Array.isArray(registered)) return
    for (const registration of registered) {
      if (!isSetupHook(registration)) continue
      if (seenHookRegistrations.has(registration)) continue
      seenHookRegistrations.add(registration)
      hooks.push(registration)
    }
  }

  const apply = (params: { key: string; value: unknown }): unknown => {
    if (hooks.length === 0) return params.value
    return applyHarnessHooks({
      hooks,
      cache,
      key: params.key,
      value: params.value,
    })
  }

  const visit = (values: Record<string, unknown>) => {
    if (hooks.length === 0) return
    for (const [key, value] of Object.entries(values)) {
      const visited = applyHarnessHooks({ hooks, cache, key, value })
      if (visited !== value) values[key] = visited
    }
  }

  return { register, apply, visit }
}

/**
 * Returns the hook registry of the ongoing `await setup(...)` call, shared
 * by every harness and `configureDependencies` call within it, including
 * runtime-nested setups — or a standalone one when called outside a setup.
 *
 * @internal
 */
export function initializeHookRegistry(): HookRegistry {
  return hookRegistrySlot.get(createHookRegistry)
}

function isSetupHook(value: unknown): value is SetupHook {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'visitMock') === 'function'
  )
}

/**
 * Applies the registered hooks to a value. Each value identity carries one
 * memo: a hook fires for a value's lineage at most once, so revisits and
 * re-exposed hook outputs never re-wrap. Keys do not participate in the
 * firing decision — only value identity does. Hooks registered after the
 * first visit extend the chain from the memoized output. Wrappable objects
 * have their function-valued data properties visited in place under
 * `key.member` labels.
 */
function applyHarnessHooks(params: {
  hooks: readonly SetupHook[]
  cache: WeakMap<object, HookVisit>
  key: string
  value: unknown
}): unknown {
  const { hooks, cache, key, value } = params
  if (isVisitableMock(value)) {
    let visit = cache.get(value)
    if (visit === undefined) {
      visit = { appliedHooks: new Set(), output: value }
      cache.set(value, visit)
    }

    let current: Mock = visit.output
    for (const hook of hooks) {
      if (visit.appliedHooks.has(hook)) continue
      const visited = hook.visitMock({ key, mock: current })
      visit.appliedHooks.add(hook)
      current = visited
    }
    visit.output = current

    cache.set(current, visit)
    return current
  }

  if (isWrappableObject(value)) {
    for (const name of Object.getOwnPropertyNames(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, name)
      if (descriptor === undefined || !('value' in descriptor)) continue
      const member = descriptor.value
      if (!isCallable(member)) continue

      const visited = applyHarnessHooks({
        hooks,
        cache,
        key: `${key}.${name}`,
        value: member,
      })
      if (visited !== member) {
        Object.defineProperty(value, name, { ...descriptor, value: visited })
      }
    }
  }
  return value
}
