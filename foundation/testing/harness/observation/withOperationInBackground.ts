import { once } from 'node:events'
import { isObservationContext } from './createObservationContext'
import type {
  ObservationContext,
  OperationScope,
} from './createObservationContext'
import { validateTimeoutMs } from './createObservationContext'
import { attachObservationDiagnostics } from './formatObservationDiagnostics'

/**
 * Use to interact with the system under test while an operation is running.
 * Pass `operation` and `interaction` callbacks. Resolves with the interaction
 * result once both succeed; rejects if either fails or the timeout expires.
 *
 * The `withOperationInBackground` returned by `setupMockObservation` supplies
 * the context.
 *
 * @see [Observation example](../examples/observation.spec.ts) for usage.
 */
export async function withOperationInBackground<Interaction>(params: {
  context: ObservationContext
  operation: (params: { signal: AbortSignal }) => unknown
  interaction: (params: {
    signal: AbortSignal
  }) => Interaction | Promise<Interaction>
  timeoutMs?: number
}): Promise<Interaction> {
  const { context } = params
  if (!isObservationContext(context)) {
    throw new Error(
      'withOperationInBackground requires a valid observation context. Obtain one from the harness or create one with createObservationContext().'
    )
  }
  if (context.disposed) {
    throw new Error(
      'The observation context is disposed; start a new harness setup or create a new context.'
    )
  }
  const outerScope = context.storage.getStore()
  if (outerScope !== undefined) {
    throw new Error(
      'Nested withOperationInBackground calls in the same observation context are not supported; run a separate operation or use another context.'
    )
  }

  const explicitTimeoutMs = params.timeoutMs
  const timeoutMs =
    explicitTimeoutMs !== undefined
      ? validateTimeoutMs({ timeoutMs: explicitTimeoutMs, name: 'timeoutMs' })
      : validateTimeoutMs({
          timeoutMs: context.operationTimeoutMs(),
          name: 'operationTimeoutMs',
        })
  const controller = new AbortController()
  const scope: OperationScope = {
    signal: controller.signal,
    startEventId: context.history.length,
    closed: false,
  }
  using _unregisterOperation = context.registerOperation({
    cancel: (reason) => controller.abort(reason),
  })

  using _closeScope = {
    [Symbol.dispose]: () => {
      scope.closed = true
      if (!controller.signal.aborted) {
        controller.abort(
          new Error(
            'The operation and interaction finished while waits were still pending; outstanding waits were cancelled.'
          )
        )
      }
    },
  }

  try {
    using _timer = setTimeout(() => {
      controller.abort(createOperationTimeoutError({ timeoutMs }))
    }, timeoutMs)

    const timeoutWatch: Promise<never> = once(controller.signal, 'abort').then(
      () => {
        throw controller.signal.reason
      },
      () => {
        throw new Error('operation timeout watch was cancelled')
      }
    )

    // retain rejection handling for the abandoned timeout watch
    void timeoutWatch.catch(() => {})

    const operationPromise = Promise.resolve(
      context.storage.run(scope, params.operation, {
        signal: controller.signal,
      })
    )
    // retain rejection handling for callbacks that outlive the function call
    void operationPromise.catch(() => {})
    const interactionPromise = Promise.resolve(
      context.storage.run(scope, params.interaction, {
        signal: controller.signal,
      })
    )
    // retain rejection handling for callbacks that outlive the function call
    void interactionPromise.catch(() => {})

    const [interactionResult] = await Promise.race([
      Promise.all([interactionPromise, operationPromise]),
      timeoutWatch,
    ])
    return interactionResult
  } catch (error) {
    // interaction or operation has thrown an error, abort
    if (!controller.signal.aborted) {
      controller.abort(error)
    }
    // ponytail: the timeline shows recent observations, not just those before
    // cancellation. Mock calls made by abort listeners can appear in it.
    const failure = await attachObservationDiagnostics({ error, context })
    throw failure
  }
}

function createOperationTimeoutError(params: { timeoutMs: number }) {
  const error = new Error(`Operation timed out after ${params.timeoutMs}ms.`)
  error.name = 'AbortError'
  return error
}
