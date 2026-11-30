import { EventEmitter, once } from 'node:events'
import { expect, it, vi, type Mock } from 'vitest'
import { createObservationContext } from './createObservationContext'
import { observeMock } from './observeMock'
import { waitForMock } from './waitForMock'

it('returns the canonical Proxy for repeated observation of the mock or its Proxy', async () => {
  await using context = createObservationContext()
  const mock = vi.fn()
  const proxy = observeMock(mock, { context })

  expect(observeMock(mock, { context })).toBe(proxy)
  expect(observeMock(proxy, { context })).toBe(proxy)
})

it('does not wrap an existing mock in an additional vi.fn', async () => {
  await using context = createObservationContext()
  const mock = vi.fn((value: string) => value)
  const proxy = observeMock(mock, { context })

  proxy('argument')
  expect(proxy.mock.calls).toEqual([['argument']])
  expect(proxy.mock.results[0]?.value).toBe('argument')
  expect(proxy.getMockImplementation?.()).toBe(mock.getMockImplementation())
})

it('preserves invocation receivers, return values, and promise identity', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const promise = Promise.resolve('fulfilled')
  proxy.mockReturnValue(promise)
  expect(proxy()).toBe(promise)

  const receiver = { marker: 'receiver' }
  proxy.mockImplementation(function (this: { marker: string }) {
    return this.marker
  })
  expect(proxy.call(receiver)).toBe('receiver')
})

it('returns the Proxy from fluent configuration methods with stable wrapper identity', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  expect(proxy.mockImplementation(() => 'value')).toBe(proxy)
  expect(proxy.mockClear()).toBe(proxy)
  expect(proxy.mockReset()).toBe(proxy)
  expect(proxy.mockName('labelled')).toBe(proxy)
  // oxlint-disable-next-line typescript/unbound-method -- wrapper identity is the behavior under test; the cached wrappers are receiver-free arrows
  expect(proxy.mockImplementation).toBe(proxy.mockImplementation)
  // oxlint-disable-next-line typescript/unbound-method -- wrapper identity is the behavior under test; the cached wrappers are receiver-free arrows
  expect(proxy.mockClear).toBe(proxy.mockClear)
})

it('preserves implementations and one-shot queues configured before observation', async () => {
  await using context = createObservationContext()
  const mock = vi.fn(() => 'default')
  mock.mockImplementationOnce(() => 'queued-before')

  const proxy = observeMock(mock, { context })
  proxy.mockReturnValueOnce('queued-after')

  expect(proxy()).toBe('queued-before')
  expect(proxy()).toBe('queued-after')
  expect(proxy()).toBe('default')
})

it('fulfills withImplementation with the canonical Proxy', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'default'),
    { context }
  )

  const syncResult = proxy.withImplementation(
    () => 'temporary',
    () => {
      expect(proxy()).toBe('temporary')
      return 'callback-result'
    }
  )
  expect(syncResult).toBe(proxy)
  expect(proxy()).toBe('default')

  const asyncResult = await proxy.withImplementation(
    () => 'temporary',
    async () => {
      expect(proxy()).toBe('temporary')
      return 'callback-result'
    }
  )
  expect(asyncResult).toBe(proxy)
  expect(proxy()).toBe('default')
})

it('re-attaches the existing Proxy after its observation context was disposed', async () => {
  const mock = vi.fn((value: string) => value)
  let firstProxy: Mock | undefined
  {
    await using context = createObservationContext()
    firstProxy = observeMock(mock, { context })
  }

  await using context = createObservationContext()
  const proxy = observeMock(mock, { context })

  expect(proxy).toBe(firstProxy)
})

it('matches only calls made after the previous observation context was disposed', async () => {
  const events = new EventEmitter()
  const mock = vi.fn(async (value: string) => value)
  mock.mockImplementationOnce(async (value) => {
    await once(events, 'complete')
    return value
  })
  let firstInvocation: Promise<string>
  {
    await using firstContext = createObservationContext()
    const proxy = observeMock(mock, { context: firstContext })
    firstInvocation = proxy('before disposal')
    // The invocation is still pending when firstContext is disposed here.
  }
  await using secondContext = createObservationContext()
  const proxy = observeMock(mock, { context: secondContext })

  // Finish the pending invocation
  events.emit('complete')
  await firstInvocation

  await proxy('after disposal')
  const call = await waitForMock({
    context: secondContext,
    mock: proxy,
    call: (observation) => observation,
  })
  const result = await waitForMock({
    context: secondContext,
    mock: proxy,
    result: (observation) => observation,
  })

  expect(call).toMatchObject({
    eventId: 0,
    callEventId: 0,
    callOrdinal: 1,
    args: ['after disposal'],
    numberOfCalls: 1,
  })
  expect(result).toMatchObject({
    eventId: 1,
    callEventId: 0,
    callOrdinal: 1,
    args: ['after disposal'],
    result: 'after disposal',
    numberOfCalls: 1,
    numberOfReturns: 1,
  })
})

it('returns a distinct Proxy that remains a Vitest mock', async () => {
  await using context = createObservationContext()
  const mock = vi.fn((value: string) => value)
  const proxy = observeMock(mock, { context })

  expect(proxy).not.toBe(mock)
  expect(vi.isMockFunction(proxy)).toBe(true)
})

it('preserves withImplementation rejection reasons', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  await expect(
    proxy.withImplementation(
      () => 'temporary',
      async () => {
        throw new Error('callback failed')
      }
    )
  ).rejects.toThrow('callback failed')
})

it('rethrows synchronous errors', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const failure = new Error('boom')
  proxy.mockImplementation(() => {
    throw failure
  })

  expect(() => proxy('argument')).toThrow('boom')
})

it('fails module-level observation without a context and suggests the fix', async () => {
  expect(() => observeMock(vi.fn())).toThrow(
    /observeMock\(mock, \{ context \}\)/
  )
})

it('rejects registering one mock in two observation contexts', async () => {
  await using firstContext = createObservationContext()
  await using secondContext = createObservationContext()

  const mock = vi.fn()
  observeMock(mock, { context: firstContext })

  expect(() => observeMock(mock, { context: secondContext })).toThrow(
    /different observation context/
  )
})
