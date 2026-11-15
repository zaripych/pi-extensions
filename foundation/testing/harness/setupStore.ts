import { AsyncLocalStorage } from 'node:async_hooks'

const storage = new AsyncLocalStorage<object>()

/**
 * Runs the body of one `await setup(...)` call. The outermost call creates
 * the ambient setup store; setups running inside another setup — including
 * runtime-nested `await setup(...)` calls — join the existing store, so
 * registries and contexts are shared across the whole setup.
 *
 * @internal
 */
export function runInSetupStore<T>(body: () => Promise<T>): Promise<T> {
  const store = storage.getStore()
  if (store !== undefined) return body()
  return storage.run({}, body)
}

/**
 * Returns the ambient setup store, or undefined outside an ongoing setup.
 *
 * @internal
 */
export function getSetupStore(): object | undefined {
  return storage.getStore()
}

/**
 * Use when multiple harnesses need to share one instance, such as a context.
 * Create the slot once and call `slot.get(create)` from each harness.
 *
 * During `await setup(...)`, the first `get` calls `create`; subsequent calls
 * return the same instance. Independent setup calls get separate instances.
 *
 * @internal
 */
export function createSetupSlot<T>() {
  const instances = new WeakMap<object, T>()

  const get = (create: () => T): T => {
    const store = storage.getStore()
    if (store === undefined) return create()

    const existing = instances.get(store)
    if (existing !== undefined) return existing

    const created = create()
    instances.set(store, created)

    return created
  }

  return { get }
}
