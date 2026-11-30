import assert from 'node:assert'
import { EventEmitter, once } from 'node:events'
import { expect, expectTypeOf, it, vi } from 'vitest'
import { createObservationContext } from './createObservationContext'
import { observeMock } from './observeMock'
import { waitForMock } from './waitForMock'
import type { WaitForMockParams } from './waitForMock'

it('returns truthy selector values unchanged', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const marker = { matched: true }

  const wait = waitForMock({
    context,
    mock: proxy,
    result: () => marker,
  })
  proxy()

  expect(await wait).toBe(marker)
})

it('resolves with the truthy value fulfilled by an async selector', async () => {
  await using context = createObservationContext()
  const record = { id: 'record-1' }
  const findRecord = vi
    .fn<(recordId: string) => Promise<typeof record>>()
    .mockResolvedValue(record)
  const proxy = observeMock(
    vi.fn(() => record.id),
    { context }
  )

  const wait = waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => findRecord(result),
  })
  proxy()

  expect(await wait).toBe(record)
})

it('infers the resolved value from the selected callback', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'value'),
    { context }
  )
  proxy()

  const inferredString = await waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => result,
  })

  expectTypeOf(inferredString).toEqualTypeOf<string>()
  expect(inferredString).toBe('value')

  const inferredCallMarker = await waitForMock({
    context,
    mock: proxy,
    call: () => ({ marker: 'call' }) as const,
  })
  expectTypeOf(inferredCallMarker).toEqualTypeOf<{ readonly marker: 'call' }>()
  expect(inferredCallMarker).toEqual({ marker: 'call' })
})

it('keeps waiting when a selector returns a falsy value', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn((value: string) => value),
    { context }
  )

  const wait = waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => result === 'match' && result,
  })
  proxy('miss')
  proxy('match')

  expect(await wait).toBe('match')
})

it('continues waiting when an async selector fulfills with a falsy value', async () => {
  await using context = createObservationContext()
  const record = { id: 'record-1' }
  const findRecord = vi.fn(async (recordId: string) =>
    recordId === record.id ? record : undefined
  )
  const proxy = observeMock(
    vi.fn((recordId: string) => recordId),
    { context }
  )

  const wait = waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => findRecord(result),
  })
  proxy('missing-record')
  proxy(record.id)

  expect(await wait).toBe(record)
})

it('passes existing and new call observations in invocation order', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn((recordId: string) => recordId),
    { context }
  )
  const call = vi.fn(
    ({ args }: { args: [string] }) => args[0] === 'record-4' && args[0]
  )

  proxy('record-1')
  proxy('record-2')
  const wait = waitForMock({
    context,
    mock: proxy,
    call,
  })
  proxy('record-3')
  proxy('record-4')

  expect(await wait).toBe('record-4')
  expect(call.mock.calls.map(([observation]) => observation.args[0])).toEqual([
    'record-1',
    'record-2',
    'record-3',
    'record-4',
  ])
})

it('reports non-scoped call and return counts for result observations', async () => {
  await using context = createObservationContext()
  const mock = observeMock(
    vi.fn((id: string) => id),
    { context }
  )

  type ResultObservation = Parameters<
    NonNullable<WaitForMockParams<typeof mock, unknown>['result']>
  >[0]
  const result = vi.fn(
    (observation: ResultObservation) =>
      observation.result === 'during' && observation
  )

  mock('before')
  mock('during')
  await waitForMock({ context, mock, result })

  expect(result.mock.calls.map(([observation]) => observation)).toMatchObject([
    { result: 'before', numberOfCalls: 1, numberOfReturns: 1 },
    { result: 'during', numberOfCalls: 2, numberOfReturns: 2 },
  ])
})

it('reports prior successful completions in numberOfReturns for each call observation', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(async (_call: string) => 'value'),
    { context }
  )

  type CallObservation = Parameters<
    NonNullable<WaitForMockParams<typeof proxy, unknown>['call']>
  >[0]
  const call = vi.fn(
    (observation: CallObservation) =>
      observation.numberOfReturns >= 2 && observation
  )

  proxy.mockRejectedValueOnce(new Error('failed invocation'))

  await proxy('failed').catch(() => undefined)
  await proxy('first')
  await proxy('second')
  const wait = waitForMock({ context, mock: proxy, call })
  await proxy('third')
  await wait

  expect(call.mock.calls.map(([observation]) => observation)).toMatchObject([
    { args: ['failed'], numberOfCalls: 1, numberOfReturns: 0 },
    { args: ['first'], numberOfCalls: 2, numberOfReturns: 0 },
    { args: ['second'], numberOfCalls: 3, numberOfReturns: 1 },
    { args: ['third'], numberOfCalls: 4, numberOfReturns: 2 },
  ])
})

it('resolves identical concurrent waits from the same observation', async () => {
  await using context = createObservationContext()

  const mock = observeMock(
    vi.fn(async () => 'value'),
    { context }
  )
  const call = mock()

  const [first, second] = await Promise.all([
    waitForMock({
      context,
      mock,
      result: ({ result }) => result === 'value' && result,
    }),
    waitForMock({
      context,
      mock,
      result: ({ result }) => result === 'value' && result,
    }),
  ])

  expect(first).toBe('value')
  expect(second).toBe('value')
  await call
})

it('keeps calls observable after mockClear', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn((call: string) => 'call:' + call),
    { context }
  )

  proxy('first')
  proxy.mockClear()
  proxy('second')
  const afterClear = await waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => result === 'call:second' && result,
  })

  expect(proxy.mock.calls).toEqual([['second']])
  expect(afterClear).toBe('call:second')
})

it('keeps calls observable after mockReset', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn((call: string) => 'call:' + call),
    { context }
  )

  proxy('first')
  proxy.mockReset()
  expect(proxy).not.toHaveBeenCalled()

  proxy.mockReturnValue('after-reset')
  expect(proxy('second')).toBe('after-reset')
  const afterReset = await waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => result === 'after-reset' && result,
  })
  expect(afterReset).toBe('after-reset')
})

it('observes calls after the Proxy is re-attached to a new context', async () => {
  const mock = vi.fn((value: string) => value)
  {
    await using context = createObservationContext()
    const firstProxy = observeMock(mock, { context })
    firstProxy('first')
  }

  await using context = createObservationContext()
  const proxy = observeMock(mock, { context })
  proxy('second')

  const matched = await waitForMock({
    context,
    mock: proxy,
    result: ({ result }) => result === 'second' && result,
  })
  expect(matched).toBe('second')
})

it('does not observe calls through the original mock reference', async () => {
  await using context = createObservationContext({
    waitForMocksTimeoutMs: () => 1,
  })
  const mock = vi.fn((value: string) => value)
  const proxy = observeMock(mock, { context })

  mock('through-original')

  await expect(
    waitForMock({
      context,
      mock: proxy,
      call: ({ args }) => args[0] === 'through-original',
    })
  ).rejects.toThrow(/Timed out after 1ms/)
})

it('matches errors from synchronous throws', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const failure = new Error('sync failure')

  proxy.mockImplementation(() => {
    throw failure
  })
  expect(() => proxy('sync')).toThrow('sync failure')
  const syncError = await waitForMock({
    context,
    mock: proxy,
    error: (observation) => observation.error === failure && observation,
  })

  expect(syncError.error).toBe(failure)
  expect(syncError.args).toEqual(['sync'])
})

it('matches errors from Promise rejections', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  proxy.mockImplementation(async () => {
    throw new Error('async failure')
  })
  const rejection = proxy('async')
  const asyncError = await waitForMock({
    context,
    mock: proxy,
    error: ({ error }) =>
      error instanceof Error && error.message === 'async failure' && error,
  })
  expect(asyncError.message).toBe('async failure')
  await expect(rejection).rejects.toThrow('async failure')
})

it('rejects the waiter when a selector throws', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'value'),
    { context }
  )

  proxy()
  await expect(
    waitForMock({
      context,
      mock: proxy,
      result: () => {
        throw new Error('selector failed')
      },
    })
  ).rejects.toThrow('selector failed')
})

it('rejects the waiter when an async selector rejects', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'value'),
    { context }
  )

  const wait = waitForMock({
    context,
    mock: proxy,
    result: async () => {
      throw new Error('selector rejected')
    },
  })
  proxy()

  await expect(wait).rejects.toThrow('selector rejected')
})

it('passes a signal linked to caller cancellation to an async selector', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'value'),
    { context }
  )
  const controller = new AbortController()
  const reason = new Error('caller cancelled')
  const call = vi.fn(async () => true)

  const wait = waitForMock({
    context,
    mock: proxy,
    signal: controller.signal,
    call,
  })
  proxy()
  await wait
  controller.abort(reason)

  expect(call).toHaveBeenCalledWith(expect.anything(), {
    signal: expect.any(AbortSignal),
  })
  expect(call).toHaveBeenCalledWith(expect.anything(), {
    signal: expect.objectContaining({ aborted: true, reason }),
  })
})

it('rejects immediately when the signal is already aborted', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  proxy('argument')

  await expect(
    waitForMock({
      context,
      mock: proxy,
      call: () => true,
      signal: AbortSignal.abort(new Error('already cancelled')),
    })
  ).rejects.toThrow('already cancelled')
})

it('stops invoking the selector once the wait is cancelled', async () => {
  await using context = createObservationContext()

  const proxy = observeMock(
    vi.fn(() => 'running'),
    { context }
  )
  const controller = new AbortController()
  const gate = new EventEmitter()
  const reason = new Error('Caller stopped waiting')

  const selector = vi.fn<(observation: { result: string }) => string | false>(
    (observation) => {
      gate.emit('started')
      // NOTE: this selector will never return true
      return observation.result === 'completed' && observation.result
    }
  )

  for (let i = 0; i < 20; i += 1) proxy()

  const wait = waitForMock({
    context,
    mock: proxy,
    result: selector,
    signal: controller.signal,
  })
  // wait until the selector is called at least once
  await once(gate, 'started')

  const callsAtAbort = selector.mock.calls.length
  expect(callsAtAbort).toBeGreaterThan(0)
  expect(callsAtAbort).toBeLessThan(20)

  // then abort
  controller.abort(reason)

  await expect(wait).rejects.toBe(reason)
  expect(selector).toHaveBeenCalledTimes(callsAtAbort)
})

it('stops awaiting a pending selector when the wait is cancelled', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'value'),
    { context }
  )
  const gate = new EventEmitter()
  const controller = new AbortController()
  const selectorStarted = once(gate, 'started')

  const wait = waitForMock({
    context,
    mock: proxy,
    signal: controller.signal,
    result: async () => {
      gate.emit('started')
      // block the selector's promise
      // so it's pending until we receive unblock event
      await once(gate, 'unblock')
      return true
    },
  })

  proxy()
  await selectorStarted
  controller.abort(new Error('cancelled while pending'))

  await expect(wait).rejects.toThrow('cancelled while pending')
  gate.emit('unblock')
})

it('overrides the context default timeout per wait', async () => {
  await using context = createObservationContext({
    waitForMocksTimeoutMs: () => 2,
  })
  const proxy = observeMock(vi.fn(), { context })

  await expect(
    waitForMock({
      context,
      mock: proxy,
      call: () => false,
      timeoutMs: 1,
    })
  ).rejects.toThrow('Timed out after 1ms')
})

it('applies an explicit timeout even when a signal is supplied', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const controller = new AbortController()

  await expect(
    waitForMock({
      context,
      mock: proxy,
      call: () => false,
      signal: controller.signal,
      timeoutMs: 1,
    })
  ).rejects.toThrow('Timed out after 1ms')
})

it('omits cancelled waits from later timeout diagnostics', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  const controller = new AbortController()
  const reason = new Error('cancelled result wait')

  const resultWait = waitForMock({
    context,
    mock: proxy,
    result: () => false,
    signal: controller.signal,
  })
  controller.abort(reason)
  const resultWaitFailure = await resultWait.then(
    () => undefined,
    (error: unknown) => error
  )
  const callWaitFailure = await waitForMock({
    context,
    mock: proxy,
    call: () => false,
    timeoutMs: 1,
  }).then(
    () => undefined,
    (error: unknown) => error
  )

  assert(resultWaitFailure instanceof Error)
  assert(callWaitFailure instanceof Error)
  expect(resultWaitFailure).toBe(reason)
  expect(callWaitFailure.message).toMatchInlineSnapshot(`
    "Timed out after 1ms waiting for call to vi.fn().

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
    Observed timeline:
      (no observations)"
  `)
})

it('omits timed-out waits from later timeout diagnostics', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const resultWaitFailure = await waitForMock({
    context,
    mock: proxy,
    result: () => false,
    timeoutMs: 1,
  }).then(
    () => undefined,
    (error: unknown) => error
  )
  const callWaitFailure = await waitForMock({
    context,
    mock: proxy,
    call: () => false,
    timeoutMs: 1,
  }).then(
    () => undefined,
    (error: unknown) => error
  )

  assert(resultWaitFailure instanceof Error)
  assert(callWaitFailure instanceof Error)
  expect(resultWaitFailure.message).toContain('waiting for result of vi.fn()')
  expect(callWaitFailure.message).toMatchInlineSnapshot(`
    "Timed out after 1ms waiting for call to vi.fn().

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
    Observed timeline:
      (no observations)"
  `)
})

it('lists pending waits and the recent timeline in timeout diagnostics', async () => {
  await using context = createObservationContext({
    waitForMocksTimeoutMs: () => 1,
  })
  const proxy = observeMock(vi.fn(), { context })
  for (let i = 0; i < 7; i += 1) proxy()

  const failure = await waitForMock({
    context,
    mock: proxy,
    call: () => false,
  }).then(
    () => undefined,
    (error: unknown) => error
  )
  // narrow the type
  assert(failure instanceof Error)

  expect(failure.message).toMatchInlineSnapshot(`
    "Timed out after 1ms waiting for call to vi.fn().

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
    Observed timeline (last 5 of 14):
      #9 vi.fn() call [5/7]() → undefined
      #10 vi.fn() call [6/7]() — pending
      #11 vi.fn() call [6/7]() → undefined
      #12 vi.fn() call [7/7]() — pending
      #13 vi.fn() call [7/7]() → undefined"
  `)
})

it('rejects an unobserved mock', async () => {
  await using context = createObservationContext()
  const mock = vi.fn()

  await expect(
    waitForMock({ context, mock, call: () => true })
  ).rejects.toThrow(/observation Proxy/)
})

it('rejects waiting on the original mock and requires its observation Proxy instead', async () => {
  await using context = createObservationContext()
  const mock = vi.fn()
  const proxy = observeMock(mock, { context })

  proxy('argument')
  const wait = waitForMock({
    context,
    mock, // Deliberately pass the original mock, not proxy.
    call: () => true,
    timeoutMs: 1,
  })

  await expect(wait).rejects.toThrow(
    'waitForMock requires an observation Proxy registered in the bound context. Obtain one from the harness or observeMock.'
  )
})

it('rejects an observation Proxy from a different context', async () => {
  await using context = createObservationContext()
  await using otherContext = createObservationContext()
  const foreign = observeMock(vi.fn(), { context: otherContext })

  await expect(
    waitForMock({ context, mock: foreign, call: () => true })
  ).rejects.toThrow(/different observation context/)
})

it('preserves invocation ordinals for overlapping async calls in timeout diagnostics', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(async (value: string) => value),
    { context }
  )

  await Promise.all([proxy('first'), proxy('second')])

  await expect(
    waitForMock({
      context,
      mock: proxy,
      call: () => false,
      timeoutMs: 1,
    })
  ).rejects.toThrowErrorMatchingInlineSnapshot(`
    [AbortError: Timed out after 1ms waiting for call to vi.fn().

    Pending waits:
      waiting for call to vi.fn()
        () => {
          return false
        }
    Observed timeline:
      #0 vi.fn() call [1/2]('first') — pending
      #1 vi.fn() call [2/2]('second') — pending
      #2 vi.fn() call [1/2]('first') → 'first'
      #3 vi.fn() call [2/2]('second') → 'second']
  `)
})
