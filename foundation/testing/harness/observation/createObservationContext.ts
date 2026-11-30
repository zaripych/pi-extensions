import { AsyncLocalStorage } from 'node:async_hooks'
import { EventEmitter } from 'node:events'
import type { Mock } from 'vitest'

/** @internal */
export const defaultWaitForMocksTimeoutMs = (): number => 5

/** @internal */
export const defaultOperationTimeoutMs = (): number => 5

export type MockObservationKind = 'call' | 'result' | 'error'

export type MockRegistration = {
  readonly underlying: Mock
  readonly labels: Set<string>
  proxy: Mock | undefined
  numberOfCalls: number
  numberOfReturns: number
}

export type MockObservationScope = {
  readonly numberOfCalls: number
  readonly numberOfReturns: number
}

export type MockObservation = {
  readonly kind: MockObservationKind
  readonly mock: Mock
  readonly registration: MockRegistration
  /** Zero-based index in this context's history, assigned before notification. */
  readonly eventId: number
  /** The originating call's eventId, shared by the call and its outcome. */
  readonly callEventId: number
  /** One-based invocation number for this registration, copied to its outcome. */
  readonly callOrdinal: number
  readonly args: readonly unknown[]
  readonly result: unknown
  readonly error: unknown
  readonly numberOfCalls: number
  readonly numberOfReturns: number
  readonly scope?: MockObservationScope
}

export type OperationScope = {
  readonly signal: AbortSignal
  readonly startEventId: number
  closed: boolean
}

export type ObservationWaiter = {
  waitingFor: {
    selectorKind: MockObservationKind
    displayName: string
    selector: (observation: never, wait: never) => unknown
  }
  describe?: () => string
  cancel: (reason: unknown) => void
}

type ObservationOperation = {
  cancel: (reason: unknown) => void
}

export type ObservationContext = {
  readonly emitter: EventEmitter
  readonly storage: AsyncLocalStorage<OperationScope>
  readonly waiters: ReadonlySet<ObservationWaiter>
  readonly history: readonly MockObservation[]
  readonly waitForMocksTimeoutMs: () => number
  readonly operationTimeoutMs: () => number
  readonly disposed: boolean
  publish: (observation: Omit<MockObservation, 'eventId'>) => void
  registerWaiter: (waiter: ObservationWaiter) => Disposable
  registerOperation: (operation: ObservationOperation) => Disposable
  [Symbol.asyncDispose]: () => Promise<void>
}

const observationContextMarker = Symbol('observationContext')

/** @internal */
export function isObservationContext(
  value: unknown
): value is ObservationContext {
  return (
    typeof value === 'object' &&
    value !== null &&
    Reflect.get(value, observationContextMarker) === true
  )
}

/** @internal */
export function validateTimeoutMs(params: {
  timeoutMs: number
  name: string
}): number {
  const { timeoutMs } = params
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 2_147_483_646
  ) {
    throw new Error(
      `${params.name} must be a positive finite number of milliseconds, received ${String(timeoutMs)}.`
    )
  }
  return timeoutMs
}

function isTimeoutFunction(value: unknown): value is () => number {
  return typeof value === 'function'
}

/**
 * Use to observe mocks without `setupMockObservation`. Pass the returned
 * context to `observeMock`, `waitForMock`, and `withOperationInBackground`.
 *
 * Optional timeout functions provide default timeouts in milliseconds.
 * Use `await using` to cancel pending waits and operations on disposal.
 *
 * @internal
 */
export function createObservationContext(
  params: {
    waitForMocksTimeoutMs?: () => number
    operationTimeoutMs?: () => number
  } = {}
): ObservationContext {
  for (const [key, value] of Object.entries(params)) {
    if (!isTimeoutFunction(value)) {
      throw new Error(
        `createObservationContext expects ${key} to be a function, received ${typeof value}.`
      )
    }
  }

  const emitter = new EventEmitter()
  // ponytail: unlimited; each waiter adds one 'observation' listener
  emitter.setMaxListeners(0)
  const storage = new AsyncLocalStorage<OperationScope>()
  const history: MockObservation[] = []
  const waiters = new Set<ObservationWaiter>()
  const operations = new Set<ObservationOperation>()
  let disposed = false

  const context: ObservationContext = {
    emitter,
    storage,
    waiters,
    history,
    waitForMocksTimeoutMs:
      params.waitForMocksTimeoutMs ?? defaultWaitForMocksTimeoutMs,
    operationTimeoutMs: params.operationTimeoutMs ?? defaultOperationTimeoutMs,
    get disposed() {
      return disposed
    },
    publish: (observation) => {
      if (disposed) return
      const event: MockObservation = { ...observation, eventId: history.length }
      history.push(event)
      emitter.emit('observation', event)
    },
    registerWaiter: (waiter) => {
      waiters.add(waiter)
      return {
        [Symbol.dispose]: () => {
          waiters.delete(waiter)
        },
      }
    },
    registerOperation: (operation) => {
      operations.add(operation)
      return {
        [Symbol.dispose]: () => {
          operations.delete(operation)
        },
      }
    },
    async [Symbol.asyncDispose]() {
      if (disposed) return
      disposed = true
      const reason = new Error('Observation context was disposed')
      for (const waiter of waiters) waiter.cancel(reason)
      waiters.clear()
      for (const operation of operations) operation.cancel(reason)
      operations.clear()
      storage.disable()
      emitter.removeAllListeners()
      history.length = 0
    },
  }
  Object.defineProperty(context, observationContextMarker, { value: true })
  return context
}
