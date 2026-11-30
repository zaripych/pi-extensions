import { on } from 'node:events'
import type { Mock } from 'vitest'
import { isObservationContext } from './createObservationContext'
import type {
  MockObservation,
  MockObservationKind,
  MockObservationScope,
  ObservationContext,
  OperationScope,
} from './createObservationContext'
import { validateTimeoutMs } from './createObservationContext'
import { getMockDisplayName, readProxyMarker } from './observeMock'
import {
  attachObservationDiagnostics,
  selectorPhrases,
} from './formatObservationDiagnostics'

type MockedArgs<M> = M extends (...args: infer A) => unknown ? A : unknown[]

type ObservationAttributes<M> = {
  eventId: number
  callEventId: number
  callOrdinal: number
  args: MockedArgs<M>
  numberOfCalls: number
  numberOfReturns: number
  scope?: MockObservationScope
}

type MockCallObservation<M> = ObservationAttributes<M> & {
  kind: 'call'
}

type MockResultObservation<M> = ObservationAttributes<M> & {
  kind: 'result'
  result: M extends (...args: never[]) => infer R ? Awaited<R> : unknown
}

type MockErrorObservation<M> = ObservationAttributes<M> & {
  kind: 'error'
  error: unknown
}

type Falsy = false | 0 | '' | null | undefined

type SelectorWaitOpts = {
  signal: AbortSignal
}

type MockSelectorParams<M extends Mock, R> =
  | {
      call: (observation: MockCallObservation<M>, wait: SelectorWaitOpts) => R
      result?: never
      error?: never
    }
  | {
      call?: never
      result: (
        observation: MockResultObservation<M>,
        wait: SelectorWaitOpts
      ) => R
      error?: never
    }
  | {
      call?: never
      result?: never
      error: (observation: MockErrorObservation<M>, wait: SelectorWaitOpts) => R
    }

export type WaitForMockParams<M extends Mock = Mock, R = unknown> = {
  context: ObservationContext
  mock: M
  signal?: AbortSignal
  timeoutMs?: number
} & MockSelectorParams<M, R>

/**
 * Use to wait for a call, result, or error from an observable mock.
 * Pass the mock and exactly one `call`, `result`, or `error` selector.
 * Resolves with the first truthy value returned by the selector.
 *
 * The `waitForMock` returned by `setupMockObservation` supplies the context.
 *
 * @see [Observation example](../examples/observation.spec.ts) for usage.
 */
export async function waitForMock<M extends Mock, R>(
  params: WaitForMockParams<M, R>
): Promise<Exclude<Awaited<R>, Falsy>> {
  const context = params.context
  if (!isObservationContext(context)) {
    throw new Error(
      'waitForMock requires a valid observation context. Obtain one from the harness or create one with createObservationContext().'
    )
  }
  if (context.disposed) {
    throw new Error(
      'The observation context is disposed; start a new harness setup or create a new context.'
    )
  }
  const displayName = getMockDisplayName(
    validateAndGetMockRegistration(params.mock, context)
  )
  if (params.signal !== undefined && !(params.signal instanceof AbortSignal)) {
    throw new Error('waitForMock signal must be an AbortSignal.')
  }
  const scope = context.storage.getStore()
  if (scope !== undefined && scope.closed) {
    throw new Error(
      'The operation and interaction already finished; new waits inside their asynchronous descendants are rejected.'
    )
  }
  const selector = getSelector(params)

  const owned = new AbortController()
  const { waitSignal, deadlineTimer } = createWaitSignal({
    scope,
    signal: params.signal,
    ownedSignal: owned.signal,
    timeoutMs: params.timeoutMs,
    getTimeoutMs: context.waitForMocksTimeoutMs,
    createTimeoutError: (timeoutMs) =>
      createTimeoutError({
        selectorKind: selector.kind,
        displayName,
        timeoutMs,
      }),
  })
  using _deadlineTimer = deadlineTimer

  let abortWatch: Promise<never> | undefined
  const waitForAbort = () => {
    if (waitSignal.aborted) return Promise.reject(waitSignal.reason)
    if (abortWatch === undefined) {
      abortWatch = new Promise((_, reject) => {
        waitSignal.addEventListener('abort', () => reject(waitSignal.reason), {
          once: true,
        })
      })
    }
    return abortWatch
  }

  // these count only if scope !== undefined, ie
  // number of calls since withBackgroundOperation has
  // started for this particular waitForMock call
  let numberOfCalls = 0
  let numberOfReturns = 0

  // ponytail: keep unmatched waits visible in diagnostics until they settle;
  // the list is useful even if a wait has timed out and is formatting its error.
  using _unregisterWaiter = context.registerWaiter({
    waitingFor: {
      selectorKind: selector.kind,
      displayName,
      selector: selector.run,
    },
    cancel: (reason) => owned.abort(reason),
  })
  try {
    if (waitSignal.aborted) throw waitSignal.reason

    for await (const observation of iterateObservations({
      context,
      signal: waitSignal,
    })) {
      if (waitSignal.aborted) throw waitSignal.reason

      if (observation.mock !== params.mock) continue

      if (scope !== undefined && observation.callEventId < scope.startEventId) {
        continue
      }

      if (scope !== undefined) {
        if (observation.kind === 'call') numberOfCalls += 1
        else if (observation.kind === 'result') numberOfReturns += 1
      }

      if (observation.kind !== selector.kind) continue

      const candidate =
        scope === undefined
          ? observation
          : { ...observation, scope: { numberOfCalls, numberOfReturns } }

      const selected = selector.run(candidate, { signal: waitSignal })
      let value: unknown
      if (isPromiseLike(selected)) {
        value = await Promise.race([selected, waitForAbort()])
      } else {
        value = selected
      }

      if (value) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- truthiness is runtime-validated; the static exclusion of falsy alternatives cannot be re-proven here
        return value as Exclude<Awaited<R>, Falsy>
      }
    }
  } catch (error) {
    if (waitSignal.aborted) {
      // ponytail: scoped waits share the operation deadline by default. With an
      // explicit wait deadline, formatting may let the operation deadline win.
      throw await attachObservationDiagnostics({
        error: waitSignal.reason,
        context,
      })
    }
    throw error
  }
  throw new Error('waitForMock ended without a match')
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof Reflect.get(value, 'then') === 'function'
  )
}

async function* iterateObservations(params: {
  context: ObservationContext
  signal: AbortSignal
}): AsyncGenerator<MockObservation, void, unknown> {
  const live = on(params.context.emitter, 'observation', {
    signal: params.signal,
  })
  const boundary = params.context.history.length
  try {
    for (let i = 0; i < boundary; i += 1) {
      const observation = params.context.history[i]
      if (observation !== undefined) yield observation
    }
    for await (const event of live) {
      yield event[0]
    }
  } finally {
    void live.return?.(undefined)
  }
}

function createWaitSignal(params: {
  scope: OperationScope | undefined
  signal: AbortSignal | undefined
  ownedSignal: AbortSignal
  timeoutMs: number | undefined
  getTimeoutMs: () => number
  createTimeoutError: (timeoutMs: number) => Error
}) {
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined

  const signals: AbortSignal[] = [params.ownedSignal]
  if (params.scope !== undefined) signals.push(params.scope.signal)
  if (params.signal !== undefined) signals.push(params.signal)

  const explicitTimeoutMs = params.timeoutMs
  if (
    explicitTimeoutMs !== undefined ||
    (params.scope === undefined && params.signal === undefined)
  ) {
    const timeoutMs =
      explicitTimeoutMs !== undefined
        ? validateTimeoutMs({ timeoutMs: explicitTimeoutMs, name: 'timeoutMs' })
        : validateTimeoutMs({
            timeoutMs: params.getTimeoutMs(),
            name: 'waitForMocksTimeoutMs',
          })

    const deadline = new AbortController()
    signals.push(deadline.signal)

    deadlineTimer = setTimeout(() => {
      deadline.abort(params.createTimeoutError(timeoutMs))
    }, timeoutMs)
  }

  return { waitSignal: AbortSignal.any(signals), deadlineTimer }
}

function createTimeoutError(params: {
  selectorKind: MockObservationKind
  displayName: string
  timeoutMs: number
}) {
  const error = new Error(
    `Timed out after ${params.timeoutMs}ms waiting for ${selectorPhrases[params.selectorKind]} ${params.displayName}.`
  )
  error.name = 'AbortError'
  return error
}

function validateAndGetMockRegistration(
  mock: unknown,
  context: ObservationContext
) {
  const marker = readProxyMarker(mock)
  if (marker === undefined || mock !== marker.registration.proxy) {
    throw new Error(
      'waitForMock requires an observation Proxy registered in the bound context. Obtain one from the harness or observeMock.'
    )
  }
  if (marker.context !== context) {
    throw new Error(
      'waitForMock received an observation Proxy from a different observation context. Use a mock observed by the bound context.'
    )
  }
  return marker.registration
}

function getSelector<M extends Mock, R>(params: WaitForMockParams<M, R>) {
  const selectors: Partial<
    Record<
      MockObservationKind,
      (observation: never, wait: SelectorWaitOpts) => unknown
    >
  > = params

  for (const kind of ['call', 'result', 'error'] as const) {
    const selector = selectors[kind]
    if (selector !== undefined) {
      return {
        kind,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- the kind filter in the wait loop routes only observations of the matching kind to the selector
        run: selector as (
          observation: MockObservation,
          wait: SelectorWaitOpts
        ) => unknown,
      }
    }
  }

  throw new Error(
    'waitForMock requires exactly one selector: call, result, or error.'
  )
}
