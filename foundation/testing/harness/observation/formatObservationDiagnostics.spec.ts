import assert from 'node:assert'
import { runInThisContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { isCallable } from '../helpers'
import { createObservationContext } from './createObservationContext'
import { createObservationSnapshot } from './formatObservationDiagnostics'
import { describeObservationContext } from './formatObservationDiagnostics'
import { formatSelectorSource } from './formatObservationDiagnostics'
import { stripInstrumentationMarkers } from './formatObservationDiagnostics'
import { addMockLabel, observeMock } from './observeMock'
import { waitForMock } from './waitForMock'

it('formats selector sources with prettier', async () => {
  const selector = () => {
    const limit = 1
    return limit < 0
  }
  await expect(formatSelectorSource(selector)).resolves.toMatchInlineSnapshot(`
    "() => {
      const limit = 1
      return limit < 0
    }"
  `)
})

it('strips instrumentation markers from selector sources', () => {
  expect(
    stripInstrumentationMarkers(
      '({result, numberOfCalls}) => { var $_$c = $_$wf(218); return $_$w(218, 99, $_$c), ($_$w(218, 100, $_$c), ($_$w(218, 102, $_$c), ($_$w(218, 104, $_$c), activeCustom !== undefined) && ($_$w(218, 105, $_$c), numberOfCalls === render.mock.calls.length)) && ($_$w(218, 103, $_$c), result.includes(params.text))) && ($_$w(218, 101, $_$c), result); }'
    )
  ).toMatchInlineSnapshot(
    `"({result, numberOfCalls}) => { return (((activeCustom !== undefined) && (numberOfCalls === render.mock.calls.length)) && (result.includes(params.text))) && (result); }"`
  )
})

it('renders expression-bodied selectors as block bodies', async () => {
  await expect(formatSelectorSource(() => false)).resolves
    .toMatchInlineSnapshot(`
    "() => {
      return false
    }"
  `)
})

it('preserves the selector return value after a line comment', async () => {
  // Vitest's transform strips comments from inline functions.
  const selector: unknown = runInThisContext(`(status) =>
    // Ignore intermediate statuses.
    status === 'ready'`)
  assert(isCallable(selector))

  await expect(formatSelectorSource(selector)).resolves.toMatchInlineSnapshot(`
    "(status) => {
      return (
        // Ignore intermediate statuses.
        status === 'ready'
      )
    }"
  `)
})

it('renders the picture captured at snapshot time', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  proxy('before snapshot')
  const snapshot = createObservationSnapshot(context)
  proxy('after snapshot')

  expect(await describeObservationContext(snapshot)).toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1]('before snapshot') — pending
      #1 vi.fn() call [1/1]('before snapshot') → undefined"
  `)
})

it('uses the mock name in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn((id: string) => id).mockName('fetchUser'), {
    context,
  })

  proxy('user-1')

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 fetchUser call [1/1]('user-1') — pending
      #1 fetchUser call [1/1]('user-1') → 'user-1'"
  `)
})

it('uses the first registration label over the mock name', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })
  addMockLabel(proxy, 'userRepository')
  addMockLabel(proxy, 'primary')

  proxy()

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 userRepository call [1/1]() — pending
      #1 userRepository call [1/1]() → undefined"
  `)
})

it('lists two pending waits alongside the timeline', async () => {
  await using context = createObservationContext({
    waitForMocksTimeoutMs: () => 1,
  })
  const fetchUser = observeMock(
    vi.fn((id: string) => id),
    { context }
  )
  addMockLabel(fetchUser, 'fetchUser')
  const saveOrder = observeMock(vi.fn().mockName('saveOrder'), { context })

  const waits = [
    waitForMock({
      context,
      mock: fetchUser,
      call: () => false,
    }).catch(() => undefined),
    waitForMock({
      context,
      mock: saveOrder,
      result: () => false,
    }).catch(() => undefined),
  ]

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      waiting for call to fetchUser
        () => {
          return false
        }
      waiting for result of saveOrder
        () => {
          return false
        }
    Observed timeline:
      (no observations)"
  `)

  await Promise.all(waits)
})

it('formats class instance arguments without dumping their internals', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  class Engine {
    readonly parts: string[] = []

    constructor() {
      for (let i = 0; i < 100; i += 1) this.parts.push(`part-${i}`)
    }
  }

  proxy(new Engine())

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1](Engine { parts: [ 'part-…) — pending
      #1 vi.fn() call [1/1](Engine { parts: [ 'part-…) → undefined"
  `)
})

it('formats mock function arguments without exploding on their internals', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const callback = vi.fn((value: string) => value)
  callback('earlier call')
  proxy(callback)

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1]([function Mock]) — pending
      #1 vi.fn() call [1/1]([function Mock]) → undefined"
  `)
})

it('truncates a big string argument in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  proxy('ab'.repeat(300))

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1]('abababababababababababa…) — pending
      #1 vi.fn() call [1/1]('abababababababababababa…) → undefined"
  `)
})

it('keeps big object arguments bounded in the observation timeline', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const wide: Record<string, number> = {}
  for (let i = 0; i < 500; i += 1) wide[`key${i}`] = i
  let deep: Record<string, unknown> = { leaf: wide }
  for (let i = 0; i < 10; i += 1) deep = { nested: deep }
  proxy(deep)
  proxy(wide)

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/2]({ nested: { nested: { ne…) — pending
      #1 vi.fn() call [1/2]({ nested: { nested: { ne…) → undefined
      #2 vi.fn() call [2/2]({ key0: 0, key1: 1, key2…) — pending
      #3 vi.fn() call [2/2]({ key0: 0, key1: 1, key2…) → undefined"
  `)
})

it('handles circular references in arguments without recursion errors', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(vi.fn(), { context })

  const node: Record<string, unknown> = { name: 'root' }
  node.self = node
  node.children = [node, node]
  proxy(node)

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1](<ref *1> { name: 'root',…) — pending
      #1 vi.fn() call [1/1](<ref *1> { name: 'root',…) → undefined"
  `)
})

it('formats a thrown error and a large result without stacks or dumps', async () => {
  await using context = createObservationContext()
  const proxy = observeMock(
    vi.fn(() => 'x'.repeat(2000)),
    { context }
  )
  const failing = observeMock(
    vi.fn(() => {
      throw new Error('boom')
    }),
    { context }
  )

  proxy()
  expect(() => failing()).toThrow('boom')

  expect(await describeObservationContext(createObservationSnapshot(context)))
    .toMatchInlineSnapshot(`
    "Pending waits:
      (none)
    Observed timeline:
      #0 vi.fn() call [1/1]() — pending
      #1 vi.fn() call [1/1]() → 'xxxxxxxxxxxxxxxxxxxxxxx…
      #2 vi.fn() call [1/1]() — pending
      #3 vi.fn() call [1/1]() → threw Error: boom"
  `)
})
