import assert from 'node:assert'
import { EventEmitter, once } from 'node:events'
import { expect, it, vi } from 'vitest'
import { createObservationContext } from './createObservationContext'
import { observeMock } from './observeMock'
import { waitForMock } from './waitForMock'
import { withOperationInBackground } from './withOperationInBackground'

function neverResolves(): Promise<never> {
  return new Promise(() => {})
}

it('resolves with the interaction result only after both callbacks succeed', async () => {
  await using context = createObservationContext()
  const events = new EventEmitter()
  let settled = false

  const interactionFinished = once(events, 'interaction-finished')
  const promise = withOperationInBackground({
    context,
    operation: () => once(events, 'operation-done'),
    interaction: async () => {
      events.emit('interaction-finished')
      return 'interaction-result'
    },
  })
  void promise.then(() => {
    settled = true
  })

  await interactionFinished
  await new Promise(setImmediate)
  expect(settled).toBe(false)

  events.emit('operation-done')
  expect(await promise).toBe('interaction-result')
  expect(settled).toBe(true)
})

it('correlates the result with its call inside the operation', async () => {
  await using context = createObservationContext()
  const mock = observeMock(
    vi.fn(async (value: string) => value),
    { context }
  )

  const result = await withOperationInBackground({
    context,
    operation: () => Promise.all([mock('first'), mock('second')]),
    interaction: async () => {
      const callObservation = await waitForMock({
        context,
        mock,
        call: (observation) => observation.args[0] === 'second' && observation,
      })
      const resultObservation = await waitForMock({
        context,
        mock,
        result: (observation) =>
          observation.callEventId === callObservation.callEventId &&
          observation,
      })
      return resultObservation.result
    },
  })

  expect(result).toBe('second')
  expect(mock).toHaveBeenCalledWith('second')
})

it('derives scoped counters from invocations started during the scenario', async () => {
  await using context = createObservationContext()

  const mock = observeMock(
    vi.fn(async (id: string) => id),
    { context }
  )

  await mock('before')

  const scoped = await withOperationInBackground({
    context,
    operation: async () => {
      await mock('during')
    },
    interaction: async () =>
      waitForMock({
        context,
        mock,
        result: (observation) => observation.result === 'during' && observation,
      }),
  })

  expect(scoped).toMatchObject({
    scope: { numberOfCalls: 1, numberOfReturns: 1 },
  })
})

it('overrides the operation timeout per call', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 5,
  })

  await expect(
    withOperationInBackground({
      context,
      operation: neverResolves,
      interaction: async () => 'interaction-result',
      timeoutMs: 1,
    })
  ).rejects.toThrow('Operation timed out after 1ms')
})

it('keeps the deadline active after the interaction finishes', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 1,
  })

  await expect(
    withOperationInBackground({
      context,
      operation: neverResolves,
      interaction: async () => 'interaction-result',
    })
  ).rejects.toThrow('Operation timed out after 1ms')
})

it('applies default operation timeout inside an operation scope', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 1,
  })
  const proxy = observeMock(vi.fn(), { context })

  await expect(
    withOperationInBackground({
      context,
      operation: () => 'operation-result',
      interaction: () =>
        waitForMock({
          context,
          mock: proxy,
          call: () => false,
        }),
    })
  ).rejects.toThrow('Operation timed out after 1ms')
})

it('applies an explicit operation timeout inside an operation scope', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 2,
  })
  const proxy = observeMock(vi.fn(), { context })

  await expect(
    withOperationInBackground({
      context,
      operation: () => 'operation-result',
      interaction: () =>
        waitForMock({
          context,
          mock: proxy,
          call: () => false,
        }),
      timeoutMs: 1,
    })
  ).rejects.toThrow('Operation timed out after 1ms')
})

it('respects the operation deadline even when the wait supplies a signal', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 1,
  })
  const controller = new AbortController()
  const proxy = observeMock(vi.fn(), { context })

  await expect(
    withOperationInBackground({
      context,
      operation: () => 'operation-result',
      interaction: () =>
        waitForMock({
          context,
          mock: proxy,
          call: () => false,
          signal: controller.signal,
        }),
    })
  ).rejects.toThrow('Operation timed out after 1ms')
})

it('attaches observation diagnostics to the operation timeout error', async () => {
  await using context = createObservationContext({
    operationTimeoutMs: () => 1,
  })
  const proxy = observeMock(
    vi.fn((id: string) => id),
    { context }
  )
  proxy('first')
  proxy('second')

  const failure = await withOperationInBackground({
    context,
    operation: () => waitForMock({ context, mock: proxy, call: () => false }),
    interaction: async () => 'interaction-result',
  }).then(
    () => undefined,
    (error: unknown) => error
  )
  assert(failure instanceof Error)
  expect(failure.message).toMatchInlineSnapshot(`
    "Operation timed out after 1ms.

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
    Observed timeline:
      #0 vi.fn() call [1/2]('first') — pending
      #1 vi.fn() call [1/2]('first') → 'first'
      #2 vi.fn() call [2/2]('second') — pending
      #3 vi.fn() call [2/2]('second') → 'second'"
  `)
})

it('preserves both pending waits in operation timeout diagnostics after waiter cleanup', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const failure = await withOperationInBackground({
    context,
    operation: neverResolves,
    interaction: () =>
      Promise.all([
        waitForMock({ context, mock: proxy, call: () => false }),
        waitForMock({ context, mock: proxy, result: () => false }),
      ]),
    timeoutMs: 1,
  }).then(
    () => undefined,
    (error: unknown) => error
  )

  assert(failure instanceof Error)
  expect(failure.message).toMatchInlineSnapshot(`
    "Operation timed out after 1ms.

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
      waiting for result of vi.fn()
        () => {
          return false
        }
    Observed timeline:
      (no observations)"
  `)
})

it('rejects outstanding waits when the operation rejects', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const failure = new Error('operation failed')
  let interactionResult:
    | { signal: AbortSignal; wait: Promise<unknown> }
    | undefined

  const promise = withOperationInBackground({
    context,
    operation: async () => {
      throw failure
    },
    interaction: ({ signal }) => {
      interactionResult = {
        signal,
        wait: waitForMock({ context, mock: proxy, call: () => false }),
      }
    },
  })

  await expect(promise).rejects.toBe(failure)
  assert(interactionResult !== undefined)
  const { signal, wait } = interactionResult
  expect(signal.aborted).toBe(true)
  expect(signal.reason).toBe(failure)
  await expect(wait).rejects.toBe(failure)
})

it('rejects outstanding waits when the interaction rejects', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const failure = new Error('interaction failed')
  let operationResult:
    | { signal: AbortSignal; wait: Promise<unknown> }
    | undefined

  const promise = withOperationInBackground({
    context,
    operation: ({ signal }) => {
      operationResult = {
        signal,
        wait: waitForMock({ context, mock: proxy, call: () => false }),
      }
    },
    interaction: async () => {
      throw failure
    },
  })

  await expect(promise).rejects.toBe(failure)
  assert(operationResult !== undefined)
  const { signal, wait } = operationResult
  expect(signal.aborted).toBe(true)
  expect(signal.reason).toBe(failure)
  await expect(wait).rejects.toBe(failure)
})

it('handles operation rejection when the interaction throws', async () => {
  await using context = createObservationContext()
  const operationFailure = new Error('operation failed')
  const interactionFailure = new Error('interaction failed')

  const promise = withOperationInBackground({
    context,
    operation: async () => {
      throw operationFailure
    },
    interaction: () => {
      throw interactionFailure
    },
  })

  await expect(promise).rejects.toBe(interactionFailure)
})

it('aborts waits still pending when the operation and interaction finished', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const { abandonedWaitPromise } = await withOperationInBackground({
    context,
    operation: () => 'operation-result',
    interaction: async () => ({
      abandonedWaitPromise: waitForMock({
        context,
        mock: proxy,
        call: () => true,
      }),
    }),
  })

  await expect(abandonedWaitPromise).rejects.toThrow(
    'The operation and interaction finished while waits were still pending; outstanding waits were cancelled.'
  )
})

it('rejects waits that start after the operation and interaction finished', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const startAbandonedWait = async () => {
    await new Promise(setImmediate)
    return waitForMock({ context, mock: proxy, call: () => true })
  }

  const { abandonedWaitPromise } = await withOperationInBackground({
    context,
    operation: () => 'operation-result',
    interaction: async () => ({
      abandonedWaitPromise: startAbandonedWait(),
    }),
  })

  await expect(abandonedWaitPromise).rejects.toThrow(
    'The operation and interaction already finished; new waits inside their asynchronous descendants are rejected.'
  )
})

it('rejects nested operations in the same context before their callbacks start', async () => {
  await using context = createObservationContext()
  let nestedOperationStarted = false
  let nestedInteractionStarted = false

  await expect(
    withOperationInBackground({
      context,
      operation: () => 'operation-result',
      interaction: async () => {
        await withOperationInBackground({
          context,
          operation: () => {
            nestedOperationStarted = true
          },
          interaction: async () => {
            nestedInteractionStarted = true
          },
        })
      },
    })
  ).rejects.toThrow(/Nested withOperationInBackground/)

  expect(nestedOperationStarted).toBe(false)
  expect(nestedInteractionStarted).toBe(false)
})
