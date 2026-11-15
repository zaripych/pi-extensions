import type { Mock } from 'vitest'
import { configureDependencies } from '../configureDependencies'
import { configureHarnesses } from '../configureHarnesses'
import { registerSetupHook } from '../registerSetupHook'
import { createObservationContext } from './createObservationContext'
import type { ObservationContext } from './createObservationContext'
import { observationContextSymbol } from './getObservationContext'
import { addMockLabel, observeMock } from './observeMock'
import { waitForMock } from './waitForMock'
import type { WaitForMockParams } from './waitForMock'
import { withOperationInBackground } from './withOperationInBackground'
import { createSetupSlot } from '../setupStore'

const defaultObservationDeps = {
  waitForMocksTimeoutMs: (): number => 5,
  operationTimeoutMs: (): number => 5,
}

type BoundWaitForMockParams<M extends Mock, R> =
  WaitForMockParams<M, R> extends infer P
    ? P extends unknown
      ? Omit<P, 'context'>
      : never
    : never

const observationContextSlot = createSetupSlot<ObservationContext>()

/**
 * Use to wait for calls, results, or errors from dependency mocks.
 * Compose before harnesses that inject those mocks. Provides `observeMock`,
 * `waitForMock`, and `withOperationInBackground` with a shared context.
 *
 * @see [Observation example](../examples/observation.spec.ts) for usage.
 */
export const setupMockObservation = configureHarnesses(
  { inferTypesFrom: { defaultDeps: defaultObservationDeps } },
  (userDeps) => configureDependencies({ userDeps }, defaultObservationDeps),
  (userDeps) => {
    const context = observationContextSlot.get(() =>
      createObservationContext({
        waitForMocksTimeoutMs: () => userDeps.waitForMocksTimeoutMs(),
        operationTimeoutMs: () => userDeps.operationTimeoutMs(),
      })
    )

    registerSetupHook({
      visitMock: ({ key, mock }) => {
        const proxy = observeMock(mock, { context })
        addMockLabel(proxy, key)
        return proxy
      },
    })

    return {
      [observationContextSymbol]: context,
      [Symbol.asyncDispose]: () => context[Symbol.asyncDispose](),
      observeMock: <T extends Mock>(
        mock: T,
        options?: { context?: ObservationContext }
      ) => observeMock(mock, { context: options?.context ?? context }),
      waitForMock: <M extends Mock, R>(params: BoundWaitForMockParams<M, R>) =>
        waitForMock({ ...params, context }),
      withOperationInBackground: <Interaction>(params: {
        operation: (params: { signal: AbortSignal }) => unknown
        interaction: (params: {
          signal: AbortSignal
        }) => Interaction | Promise<Interaction>
        timeoutMs?: number
      }) => withOperationInBackground({ ...params, context }),
    }
  }
)
