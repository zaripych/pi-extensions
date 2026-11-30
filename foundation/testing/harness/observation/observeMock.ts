import { vi, type Mock } from 'vitest'
import { isObservationContext } from './createObservationContext'
import type {
  MockObservation,
  MockRegistration,
  ObservationContext,
} from './createObservationContext'

/**
 * Use to make a Vitest mock observable by `waitForMock`. Pass the mock and
 * an observation context, then use the returned Proxy instead of the mock.
 *
 * The `observeMock` returned by `setupMockObservation` supplies the context.
 */
export function observeMock<T extends Mock>(
  mock: T,
  options?: { context?: ObservationContext }
): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- the canonical Proxy wraps this exact mock, so it shares its type
  return observeMockInContext(mock, options) as T
}

function observeMockInContext(
  mock: Mock,
  options?: { context?: ObservationContext }
): Mock {
  const context = options?.context
  if (!isObservationContext(context)) {
    throw new Error(
      'observeMock requires an observation context. Pass one explicitly: observeMock(mock, { context }). ' +
        'Obtain it with getObservationContext(harness), or create one with createObservationContext() and share it across mocks.'
    )
  }
  if (!vi.isMockFunction(mock)) {
    throw new Error(
      'observeMock requires a Vitest mock function. Wrap the function with vi.fn first.'
    )
  }

  const marker = readProxyMarker(mock)
  if (marker !== undefined) {
    if (marker.context === context) return marker.registration.proxy ?? mock
    if (!marker.context.disposed) {
      throw new Error(
        'This mock is already observed by a different observation context. ' +
          'Use a separate mock per context; a mock can only be registered once.'
      )
    }
    const registration = createRegistration({
      mock: marker.registration.underlying,
    })
    registration.proxy = marker.registration.proxy
    marker.context = context
    marker.registration = registration
    return registration.proxy ?? mock
  }

  const registration = createRegistration({ mock })
  const freshMarker: ObservedProxyMarker = { context, registration }
  Reflect.set(mock, observedProxyMarker, freshMarker)
  // util.inspect only honors the custom-inspect symbol as an own property,
  // so it lives on the target mock; the proxy forwards the own-property
  // lookup and reads the marker, which is mutated in place on re-registration.
  Reflect.set(mock, customInspectSymbol, () =>
    getMockDisplayName(freshMarker.registration)
  )
  registration.proxy = createObservedProxy({ mock, marker: freshMarker })
  return registration.proxy
}

const customInspectSymbol = Symbol.for('nodejs.util.inspect.custom')

/** @internal */
export const observedProxyMarker = Symbol('observedProxy')

/** @internal */
export function addMockLabel(proxy: Mock, label: string): void {
  const marker = readProxyMarker(proxy)
  marker?.registration.labels.add(label)
}

/** @internal */
export function getMockDisplayName(registration: MockRegistration): string {
  const label = [...registration.labels][0]
  return label ?? registration.underlying.getMockName()
}

type ObservedProxyMarker = {
  context: ObservationContext
  registration: MockRegistration
}

/** @internal */
export function readProxyMarker(
  mock: unknown
): ObservedProxyMarker | undefined {
  if (typeof mock !== 'function') return undefined
  const marker = Reflect.get(mock, observedProxyMarker)
  return isProxyMarker(marker) ? marker : undefined
}

function isProxyMarker(value: unknown): value is ObservedProxyMarker {
  return (
    typeof value === 'object' &&
    value !== null &&
    isObservationContext(Reflect.get(value, 'context'))
  )
}

const mockApiMembers = new Set([
  'getMockImplementation',
  'getMockName',
  'mockImplementation',
  'mockImplementationOnce',
  'withImplementation',
  'mockReturnThis',
  'mockReturnValue',
  'mockReturnValueOnce',
  'mockThrow',
  'mockThrowOnce',
  'mockResolvedValue',
  'mockResolvedValueOnce',
  'mockRejectedValue',
  'mockRejectedValueOnce',
  'mockClear',
  'mockReset',
  'mockRestore',
  'mockName',
])

function isPromise(value: unknown): value is Promise<unknown> {
  return value instanceof Promise
}

function isCallable(value: unknown): value is (...args: unknown[]) => unknown {
  return typeof value === 'function'
}

function createRegistration(params: { mock: Mock }): MockRegistration {
  return {
    underlying: params.mock,
    labels: new Set<string>(),
    proxy: undefined,
    numberOfCalls: 0,
    numberOfReturns: 0,
  }
}

function createObservedProxy<T extends Mock>(params: {
  mock: T
  marker: ObservedProxyMarker
}): T {
  const { mock, marker } = params
  const methodWrappers = new Map<string, (...args: unknown[]) => unknown>()

  const proxy: T = new Proxy(mock, {
    apply(target, thisArg, argsArray) {
      const { context, registration } = marker
      registration.numberOfCalls += 1
      const args: unknown[] = Array.from(argsArray)
      const call: Omit<MockObservation, 'eventId'> = {
        kind: 'call',
        mock: proxy,
        registration,
        callEventId: context.history.length,
        callOrdinal: registration.numberOfCalls,
        args,
        result: undefined,
        error: undefined,
        numberOfCalls: registration.numberOfCalls,
        numberOfReturns: registration.numberOfReturns,
      }
      context.publish(call)

      const publishOutcome = (kind: 'result' | 'error', value: unknown) => {
        if (kind === 'result') registration.numberOfReturns += 1
        const outcome: Omit<MockObservation, 'eventId'> = {
          kind,
          mock: proxy,
          registration,
          callEventId: call.callEventId,
          callOrdinal: call.callOrdinal,
          args,
          result: kind === 'result' ? value : undefined,
          error: kind === 'error' ? value : undefined,
          numberOfCalls: registration.numberOfCalls,
          numberOfReturns: registration.numberOfReturns,
        }
        context.publish(outcome)
      }

      let returned: unknown
      try {
        returned = Reflect.apply(target, thisArg, args)
      } catch (error) {
        publishOutcome('error', error)
        throw error
      }
      if (isPromise(returned)) {
        void returned.then(
          (value) => publishOutcome('result', value),
          (error) => publishOutcome('error', error)
        )
      } else {
        publishOutcome('result', returned)
      }
      return returned
    },

    get(target, prop) {
      if (prop === observedProxyMarker) return marker
      if (typeof prop !== 'string' || !mockApiMembers.has(prop)) {
        return Reflect.get(target, prop, target)
      }
      const cached = methodWrappers.get(prop)
      if (cached !== undefined) return cached
      const method = Reflect.get(target, prop, target)
      if (!isCallable(method)) return method
      const wrapper = (...callArgs: unknown[]) => {
        const result = method.apply(target, callArgs)
        if (result === target) return proxy
        if (isPromise(result)) {
          return result.then(
            (fulfilled) => (fulfilled === target ? proxy : fulfilled),
            (reason) => {
              throw reason
            }
          )
        }
        return result
      }
      methodWrappers.set(prop, wrapper)
      return wrapper
    },
  })

  return proxy
}
